// All the photo work lives here: opening it, shrinking it, cropping it and saving it.
// Nothing here touches the page itself. heic-worker.js uses this file too.

const OUT_WIDTH = 1200;               // 4 inches, at 300 dots per inch
const OUT_HEIGHT = 1800;              // 6 inches, same idea
const MAX_BYTES = 2_000_000;          // 2 MB
const MAX_ZOOM = 2;                   // how far the zoom slider on the page goes
const MAX_CANVAS_PIXELS = 16_000_000; // iPhone Safari gives up on canvases much bigger than this

// Use this for errors we want to show to the user, so keep the message friendly.
class PhotoError extends Error {}

// What kind of file did we get?

// We can't trust the file name (a HEIC can be called photo.jpg),
// so we peek at the first few bytes instead.
async function detectType(file) {
  const bytes = new Uint8Array(await file.slice(0, 64).arrayBuffer());
  const text = String.fromCharCode(...bytes);

  if (text.startsWith("\xFF\xD8\xFF")) return "jpeg";
  if (text.startsWith("\x89PNG")) return "png";
  if (text.startsWith("GIF8")) return "gif";
  if (text.startsWith("BM")) return "bmp";
  if (text.startsWith("RIFF") && text.slice(8, 12) === "WEBP") return "webp";
  if (text.startsWith("%PDF")) return "pdf";

  // HEIC and AVIF look alike from outside. The names written after "ftyp" tell which is which.
  if (text.slice(4, 8) === "ftyp") {
    const brands = text.slice(8, bytes[3]); // byte 3 says how long this first part is
    if (/avif|avis/.test(brands)) return "avif";
    if (/heic|heix|heim|heis|hevc|hevx|mif1|msf1/.test(brands)) return "heic";
  }
  return "unknown";
}

// Open the photo, the right way up and not too big

// Gives back { canvas, width, height }: a smaller copy to work with, plus the original size.
async function openPhoto(file, onProgress) {
  if (file.size === 0) throw new PhotoError("That file is empty. Try another photo.");

  const type = await detectType(file);
  if (type === "pdf") throw new PhotoError("That's a PDF, not a photo. Pick a JPG, PNG, WebP or HEIC.");
  if (type === "unknown") throw new PhotoError("That doesn't look like a photo. Pick a JPG, PNG, WebP or HEIC.");

  let opened;
  try {
    opened = await openWithBrowser(file);
  } catch {
    // Safari can open HEIC on its own. Chrome and Firefox can't, so we convert it for them.
    if (type !== "heic") {
      throw new PhotoError("This photo is damaged, or your browser can't open it. Try another one.");
    }
    opened = await openWithConverter(file, onProgress);
  }
  if (opened.width < 2 || opened.height < 3) {
    throw new PhotoError("This photo is too tiny to crop. Try a bigger one.");
  }
  return opened;
}

async function openWithBrowser(file) {
  const img = new Image();
  img.src = URL.createObjectURL(file);
  try {
    await img.decode();
    // The browser has already turned the photo the right way up, so don't rotate it again.
    const { naturalWidth: width, naturalHeight: height } = img;
    return { canvas: drawSmaller(img, width, height), width, height };
  } finally {
    URL.revokeObjectURL(img.src);
  }
}

// Converting is slow, so it runs in the background (a worker) and the page doesn't freeze.
function openWithConverter(file, onProgress) {
  return new Promise((resolve, reject) => {
    const worker = new Worker("heic-worker.js");
    const fail = (reason, converterReady) => {
      worker.terminate();
      console.error("HEIC converter:", reason); // the real error, so we can actually debug it
      reject(new PhotoError(converterReady
        ? "Couldn't read this HEIC. Try another one, or send the photo to yourself as a JPG."
        : "The HEIC converter didn't load. Refresh the page and try again."));
    };
    worker.onerror = (event) => fail(event.message || "heic-worker.js didn't load", false);
    worker.onmessage = ({ data }) => {
      if (data.error) return fail(data.error, data.converterReady);
      if (data.progress) return onProgress(data.progress);
      worker.terminate(); // done with it, this frees the memory the full-size photo was using
      const { bitmap, width, height } = data;
      const canvas = drawSmaller(bitmap, bitmap.width, bitmap.height);
      bitmap.close();
      resolve({ canvas, width, height });
    };
    worker.postMessage(file);
  });
}

// Keep it big enough to still look sharp at 1200 x 1800 when zoomed in,
// but never make it bigger than the original.
function workingSize(width, height) {
  const scale = Math.min(
    1,
    MAX_ZOOM * Math.max(OUT_WIDTH / width, OUT_HEIGHT / height),
    Math.sqrt(MAX_CANVAS_PIXELS / (width * height)),
  );
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

function drawSmaller(image, width, height) {
  const canvas = document.createElement("canvas");
  Object.assign(canvas, workingSize(width, height));
  drawOnWhite(canvas, image, 0, 0, width, height);
  return canvas;
}

// JPEG can't do see-through, so we paint white first. Otherwise those parts turn black.
function drawOnWhite(canvas, image, x, y, width, height) {
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(image, x, y, width, height, 0, 0, canvas.width, canvas.height);
}

// Where should the crop start?

// We look for the busiest part of the photo, since people and objects usually have
// more edges and stronger colours than the background. It's only a guess, it can't spot faces.
// Gives back a number from 0 to 1: how far along the crop should sit.
function findSubject(photo) {
  // A tiny copy (64 pixels on the long side) is enough to find something big, and it's fast.
  const scale = 64 / Math.max(photo.width, photo.height);
  const small = document.createElement("canvas");
  small.width = Math.max(1, Math.round(photo.width * scale));
  small.height = Math.max(1, Math.round(photo.height * scale));
  drawOnWhite(small, photo, 0, 0, photo.width, photo.height);
  const { data } = small.getContext("2d").getImageData(0, 0, small.width, small.height);
  return busiestPosition(data, small.width, small.height);
}

function busiestPosition(pixels, width, height) {
  const difference = (i, colour) =>
    Math.abs(pixels[i] - colour[0]) + Math.abs(pixels[i + 1] - colour[1]) + Math.abs(pixels[i + 2] - colour[2]);
  const colourAt = (i) => [pixels[i], pixels[i + 1], pixels[i + 2]];

  const average = [0, 0, 0];
  for (let i = 0; i < pixels.length; i += 4) {
    for (const c of [0, 1, 2]) average[c] += pixels[i + c] / (width * height);
  }

  // Score every column (wide photo) or every row (tall photo) on how much is going on in it.
  const isWide = width / height > 4 / 6;
  const busy = new Array(isWide ? width : height).fill(0);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = (y * width + x) * 4;
      const edges = [i - 4, i + 4, i - width * 4, i + width * 4]
        .reduce((sum, neighbour) => sum + difference(i, colourAt(neighbour)) / 4, 0);
      // We cap this so a few sharp things, like railings or text, don't take over.
      busy[isWide ? x : y] += Math.min(edges, 60) + difference(i, average) / 10;
    }
  }

  // Now slide the crop across and score each spot. Stuff near the middle of the crop counts more.
  const cropLength = isWide ? (height * 4) / 6 : (width * 6) / 4;
  const spare = busy.length - cropLength;
  const score = (position) => busy.reduce((sum, amount, i) => {
    const fromMiddle = Math.abs(i + 0.5 - spare * position - cropLength / 2) / (cropLength / 2);
    return sum + amount * Math.max(0, 1 - fromMiddle);
  }, 0);

  // Stick to the centre unless another spot is at least 20% better.
  let best = 0.5;
  let bestScore = score(0.5) * 1.2;
  for (let position = 0; position <= 1; position += 0.05) {
    if (score(position) > bestScore) {
      best = position;
      bestScore = score(position);
    }
  }
  return best;
}

// Cut out the 4:6 part

// Works out which part of the photo to keep.
// view.zoom: 1 keeps as much as we can, 2 keeps half the width and half the height.
// view.x and view.y: 0 is left or top, 0.5 is the middle, 1 is right or bottom.
function cropBox(photo, view) {
  const width = Math.min(photo.width, (photo.height * 4) / 6) / view.zoom;
  const height = (width * 6) / 4;
  return {
    x: (photo.width - width) * view.x,
    y: (photo.height - height) * view.y,
    width,
    height,
  };
}

function crop(photo, view) {
  const box = cropBox(photo, view);
  // We build the size from 2 x 3 blocks, so the shape is always exactly 4:6.
  const blocks = Math.max(1, Math.min(OUT_WIDTH / 2, Math.floor(box.width / 2 + 0.01)));

  const canvas = document.createElement("canvas");
  canvas.width = blocks * 2;
  canvas.height = blocks * 3;
  drawOnWhite(canvas, photo, box.x, box.y, box.width, box.height);
  return canvas;
}

// Get the file under 2 MB

// Try the best quality first, and only go lower if the file is still too big.
async function compress(canvas) {
  for (const quality of [0.92, 0.85, 0.75, 0.6, 0.45, 0.3]) {
    const blob = await new Promise((done) => canvas.toBlob(done, "image/jpeg", quality));
    if (blob && blob.size < MAX_BYTES) return setPrintSize(blob, canvas.width);
  }
  throw new PhotoError("Couldn't get this photo under 2 MB. Try another one.");
}

// Notes the dots per inch inside the file, so it prints at 4 x 6 inches.
// (1200 pixels over 4 inches is 300.) That setting sits in the first 18 bytes of a JPEG.
async function setPrintSize(blob, width) {
  const start = new Uint8Array(await blob.slice(0, 18).arrayBuffer());
  if (String.fromCharCode(...start.slice(6, 10)) !== "JFIF") return blob; // nowhere to write it, leave as is
  const dotsPerInch = Math.max(1, Math.round(width / 4));
  start[13] = 1; // 1 means "per inch"
  start[14] = start[16] = dotsPerInch >> 8;  // each number is split over two bytes
  start[15] = start[17] = dotsPerInch & 255;
  return new Blob([start, blob.slice(18)], { type: "image/jpeg" });
}