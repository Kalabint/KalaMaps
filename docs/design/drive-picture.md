---
title: Drive picture
parent: Design
nav_order: 15
---

# Drive picture

The Picture button beside a drive's links (`TripLinks`) makes an image of that drive to send. Code: `src/lib/picture/` (`track.ts` breaks, trim, thinning; `model.ts` layout; `draw.ts` canvas) and `DrivePictureSheet.svelte`.

## Decisions

- **Drawn in the browser, no base map.** Nothing goes to a server or a tile provider, so sending a picture publishes only the picture.
- **What it never carries:** device name, place names, coordinates; not in the pixels, the file name or metadata.
- **Hide start and end, on by default:** 300 m of way, or a fifth of a short drive, is cut from each end of line, ribbon and profile. A drive that passes home again in its middle still shows that pass. The figures stay those of the whole drive.
- **Figures come from the server** (`/api/drives/stats`), never off the drawn line. A missing one is left out.
- **Gaps:** the map pages' chord gate depends on the camera and never fires with the whole drive in view, so the picture breaks the line by the fixes: a silence over 120 s (and over five times the drive's median spacing) with 200 m covered, or a step over 400 km/h that the reported speeds do not bear out. The latter adds no way, which drops a lone far position.
- **Grounds are the user's choice**, not the app's mode: `--km-pic-*` in `theme.css`.
- **Speeds are averaged for drawing:** the line's colour over a line width, the ribbon over 4 px of way; raw fixes bead the line and turn a long day of stopping into a barcode. Stops (2 min or more) get a dot and a notch only when there are at most eight. The top speed figure is the server's, unaveraged.
