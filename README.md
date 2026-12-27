# Four by Six

Crop any photo to a 4:6 portrait under 2 MB, right in the browser. Nothing is uploaded.

**Try it: https://devvrathtewatia.github.io/four-by-six/** (tap "Sideways HEIC" for the hard case)

- Opens JPG, PNG, WebP and iPhone HEIC, and turns sideways photos upright.
- Starts the crop on the busiest part of the photo when that's clearly better than the centre.
- Drag and pinch to choose what stays. The preview matches the saved file.
- Saves a JPEG of up to 1200 × 1800, always under 2 MB, sized to print at 4 × 6 inches.
- Plain HTML, CSS and JavaScript. No framework, build step or server.

## How it handles a 10 MB sideways HEIC

1. **Check the contents, not the name.** A HEIC can arrive labelled as a JPG, so the page reads the file's first bytes.
2. **Convert only if needed.** Safari can open HEIC itself. Other browsers get a converter, which downloads only when someone picks a HEIC.
3. **Turn it once.** The browser and the converter both apply the photo's rotation, so the code never rotates it again. Doing it twice is the usual bug.
4. **Watch the memory.** 10 MB is the compressed size. A 48-megapixel photo takes about 195 MB once opened, so it's converted and shrunk in a background worker, which is then closed to free the memory. The page stays responsive.

**The limit:** a phone with very little memory could still fail. The next step would be converting on a server and deleting the file straight after. That isn't built.

## The code

| File | What it does |
|---|---|
| `index.html`, `style.css` | The page and its look |
| `app.js` | Picking, dragging, zooming and showing the result |
| `photo.js` | Opening, shrinking, choosing the crop, cropping and compressing |
| `heic-worker.js` | Converts HEIC in the background, only when needed |

To run it on your computer, use `python3 -m http.server` in this folder and open http://localhost:8000. Opening `index.html` directly won't load the samples or convert HEIC.

HEIC conversion uses [libheif](https://github.com/strukturag/libheif). The typeface is Sofia Sans. Their licences are included.
