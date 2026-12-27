// Converts an iPhone HEIC for browsers that can't open one.
// It runs in the background, and only loads when someone picks a HEIC.

importScripts("photo.js"); // for workingSize()

onmessage = async ({ data: file }) => {
  let converterReady = false;
  try {
    postMessage({ progress: "Getting the HEIC converter…" });
    importScripts("libheif.js");
    const converter = await libheif({ locateFile: (name) => name });
    converterReady = true;

    postMessage({ progress: "Converting your HEIC photo…" });
    const bytes = new Uint8Array(await file.arrayBuffer());
    const images = new converter.HeifDecoder().decode(bytes);
    const image = images.find((one) => one.is_primary()) || images[0];

    // libheif has already turned the photo upright, so these are the upright sizes.
    const width = image.get_width();
    const height = image.get_height();

    // Full size here: 4 bytes for every pixel, so 48 megapixels needs about 190 MB.
    const pixels = emptyPixels(width, height, colorSpaceOf(bytes));
    await new Promise((done, fail) => {
      image.display(pixels, (result) => (result ? done() : fail(new Error("Couldn't read the photo"))));
    });

    // Shrink before handing it back, so the page never holds the full-size photo.
    const small = workingSize(width, height);
    const bitmap = await createImageBitmap(pixels, {
      resizeWidth: small.width,
      resizeHeight: small.height,
      resizeQuality: "high",
    }).catch(() => createImageBitmap(pixels)); // can't shrink here? The page will do it instead
    postMessage({ bitmap, width, height }, [bitmap]);
  } catch (error) {
    // Say which step failed: downloading the converter, or reading the photo.
    postMessage({ error: String(error), converterReady });
  }
};

// Many Firefox versions give an error if you name a colour space here.
// For those we leave it out: the photo still opens, but iPhone colours look a little duller.
function emptyPixels(width, height, colorSpace) {
  try {
    return new ImageData(width, height, { colorSpace });
  } catch {
    return new ImageData(width, height);
  }
}

// iPhones save colours in "Display P3". Without this check, they would come out dull.
// The name sits near the start of the file, with a zero byte before each letter.
function colorSpaceOf(bytes) {
  const start = String.fromCharCode(...bytes.subarray(0, 20_000)).replaceAll("\0", "");
  return start.includes("Display P3") ? "display-p3" : "srgb";
}
