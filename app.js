// Everything on the page: picking a photo, moving it around and showing the result.
// The actual photo work is in photo.js.

const $ = (id) => document.getElementById(id);
const frame = $("frame");

let photo = null;          // our smaller, right-way-up copy (a canvas)
let view = null;           // which part of it we're keeping, see cropBox() in photo.js
let latestPick = 0;        // goes up with every new photo, so a slow old one can't overwrite it
let latestSave = 0;        // same trick, but for saving
let saveTimer = 0;
let savedUrl = "";         // the finished JPEG the Download button points to
let originalSize = 0;      // in bytes
let originalShape = "";    // something like "3024 × 4032"
let openedIn = "";         // seconds it took to open
const fingers = new Map(); // where each finger (or the mouse) is while pressing on the photo

// Picking a photo

$("file").addEventListener("change", (event) => {
  const [file] = event.target.files;
  event.target.value = ""; // so you can pick the same photo again
  if (file) usePhoto(file);
});

// On a laptop you can also drop a photo anywhere on the page, or just paste it.
addEventListener("dragover", (event) => event.preventDefault());
addEventListener("drop", (event) => {
  event.preventDefault();
  const [file] = event.dataTransfer.files;
  if (file) usePhoto(file);
});
addEventListener("paste", (event) => {
  const [file] = event.clipboardData.files;
  if (file) usePhoto(file);
});

// Sample photos go through the same steps as your own.
for (const button of document.querySelectorAll("[data-sample]")) {
  button.addEventListener("click", () => {
    usePhoto(fetchSample(button.dataset.sample));
  });
}

async function fetchSample(name) {
  const response = await fetch(name).catch(() => null);
  if (!response?.ok) throw new PhotoError("Couldn't load that sample. Check your connection and try again.");
  return new File([await response.blob()], name);
}

// You can pass a file here, or a promise that will give one.
async function usePhoto(fileOrPromise) {
  const pick = ++latestPick;
  const isOld = () => pick !== latestPick;
  clearTimeout(saveTimer);
  latestSave++; // forget any save still running for the last photo
  frame.classList.remove("moving");

  $("error").textContent = "";
  $("busy").textContent = "Opening your photo…";
  document.body.dataset.state = "busy";

  try {
    const file = await fileOrPromise;
    const startedAt = performance.now();
    const opened = await openPhoto(file, (message) => {
      if (!isOld()) $("busy").textContent = message;
    });
    if (isOld()) return;

    originalSize = file.size;
    originalShape = `${opened.width} × ${opened.height}`;
    $("download").download = file.name.replace(/\.[^.]*$/, "") + "-4x6.jpg";
    showPhoto(opened.canvas);
    openedIn = Math.max(0.1, (performance.now() - startedAt) / 1000).toFixed(1);
    await saveCrop();
    if (isOld()) return;
    document.body.dataset.state = "ready";
  } catch (error) {
    if (isOld()) return;
    $("error").textContent = error instanceof PhotoError
      ? error.message
      : "Something went wrong with this photo. Try another one.";
    if (!(error instanceof PhotoError)) console.error(error);
    // A bad file shouldn't throw away the photo you already had.
    document.body.dataset.state = photo ? "ready" : "empty";
    if (photo) updateDownload();
  }
  $("busy").textContent = "";
}

// Showing it

function showPhoto(canvas) {
  photo = canvas;
  // Before zooming, a photo can only slide one way, so one number works for both x and y.
  const start = findSubject(photo);
  view = { x: start, y: start, zoom: 1 };
  $("zoom").value = 1;
  $("scene").hidden = true;
  $("choose").textContent = "Choose another photo";
  frame.tabIndex = 0;

  photo.id = "photo";
  photo.className = "new"; // this starts the little entry animation
  $("photo").replaceWith(photo);
  $("backdrop").getContext("2d").drawImage(photo, 0, 0, 24, 24);
  placePhoto();
}

// Uses the same cropBox() as the saved file, so what you see is what you get.
function placePhoto() {
  const box = cropBox(photo, view);
  photo.style.width = (photo.width / box.width) * 100 + "%";
  photo.style.height = (photo.height / box.height) * 100 + "%";
  photo.style.left = (-box.x / box.width) * 100 + "%";
  photo.style.top = (-box.y / box.height) * 100 + "%";
}

function showSizes(newSize, newWidth, newHeight) {
  $("details").textContent =
    `Was ${originalShape}, now ${newWidth} × ${newHeight}. Opened on this device in ${openedIn} seconds.`;
  // Less than 600 pixels over 4 inches is under 150 dots per inch, and prints start looking soft.
  $("soft").hidden = newWidth >= 600;

  const longest = Math.max(originalSize, newSize, MAX_BYTES);
  const percent = (bytes) => (bytes / longest) * 100 + "%";
  $("before-size").textContent = formatSize(originalSize);
  $("after-size").textContent = formatSize(newSize);
  $("before-bar").style.width = percent(originalSize);
  $("after-bar").style.width = percent(newSize);
  $("limit").style.left = percent(MAX_BYTES);
  $("limit").classList.toggle("flip", MAX_BYTES / longest > 0.6); // so the label doesn't fall off the page
}

function formatSize(bytes) {
  return bytes >= 1_000_000
    ? (bytes / 1_000_000).toFixed(1) + " MB"
    : Math.max(1, Math.round(bytes / 1000)) + " KB";
}

// Moving and zooming

// Drags, pinches, zooming and key presses all come through here.
function changeView(changes) {
  const between = (low, value, high) => Math.min(high, Math.max(low, value));
  const wanted = { ...view, ...changes };
  view = {
    x: between(0, wanted.x, 1),
    y: between(0, wanted.y, 1),
    zoom: between(1, wanted.zoom, MAX_ZOOM),
  };
  $("zoom").value = view.zoom;
  placePhoto();
  frame.classList.add("moving");

  // The saved file is old now. We remove the link so Download waits for the new one,
  // which we make once you've stopped moving for a moment.
  $("download").removeAttribute("href");
  latestSave++; // any save still running has the old crop, so skip it
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    frame.classList.remove("moving");
    updateDownload();
  }, 200);
}

$("zoom").addEventListener("input", (event) => changeView({ zoom: Number(event.target.value) }));

// One finger drags. Two fingers can drag and zoom together.
frame.addEventListener("pointerdown", (event) => {
  if (document.body.dataset.state !== "ready") return;
  frame.setPointerCapture(event.pointerId);
  frame.classList.add("dragging");
  fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
});

frame.addEventListener("pointermove", (event) => {
  if (!fingers.has(event.pointerId) || document.body.dataset.state !== "ready") return;
  const before = middleAndSpread();
  fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  const after = middleAndSpread();

  // How much of the photo is out of sight each way. If nothing is, it can't move that way.
  const hiddenX = photo.offsetWidth - frame.offsetWidth;
  const hiddenY = photo.offsetHeight - frame.offsetHeight;
  changeView({
    x: hiddenX > 1 ? view.x - (after.x - before.x) / hiddenX : view.x,
    y: hiddenY > 1 ? view.y - (after.y - before.y) / hiddenY : view.y,
    zoom: view.zoom * (after.spread / before.spread),
  });
});

for (const type of ["pointerup", "pointercancel"]) {
  frame.addEventListener(type, (event) => {
    fingers.delete(event.pointerId);
    if (fingers.size === 0) frame.classList.remove("dragging");
  });
}

// Finds the middle point between the first two fingers, and the gap between them.
// With just one finger the gap never changes, so it only drags.
function middleAndSpread() {
  const [a, b = a] = fingers.values();
  return {
    x: (a.x + b.x) / 2,
    y: (a.y + b.y) / 2,
    spread: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
  };
}

frame.addEventListener("keydown", (event) => {
  if (document.body.dataset.state !== "ready") return;
  const step = {
    ArrowLeft: { x: view.x - 0.05 },
    ArrowRight: { x: view.x + 0.05 },
    ArrowUp: { y: view.y - 0.05 },
    ArrowDown: { y: view.y + 0.05 },
  }[event.key];
  if (!step) return;
  event.preventDefault();
  changeView(step);
});

// Saving

// We make the JPEG right away, so Download is instant and the size we show is the real one.
async function saveCrop() {
  const save = ++latestSave;
  const cropped = crop(photo, view);
  const blob = await compress(cropped);
  if (save !== latestSave) return;

  URL.revokeObjectURL(savedUrl);
  savedUrl = URL.createObjectURL(blob);
  $("download").href = savedUrl;
  showSizes(blob.size, cropped.width, cropped.height);
}

function updateDownload() {
  saveCrop().catch((error) => {
    $("error").textContent = "Couldn't save that crop. Try moving it again.";
    console.error(error);
  });
}