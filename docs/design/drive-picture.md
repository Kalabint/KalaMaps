---
title: Drive picture
parent: Design
nav_order: 15
---

# Drive picture

The Picture button beside a drive's links (`TripLinks`) makes an image of that drive to send. Code: `src/lib/picture/` (`track.ts` breaks, trim, thinning; `model.ts` layout; `draw.ts` canvas; `basemap.ts` the map) and `DrivePictureSheet.svelte`.

## Decisions

- **Drawn in the browser.** The picture goes nowhere until its maker sends it.
- **What it carries is its maker's choice:** three switches, each off until turned on and remembered on the device. "Device name" puts the name from `/api/devices` with the date; "Place names" the names at start and end; "Coordinates" both ends to five decimals. Device and place names also go into the file name. Off, none of it is in the pixels, the file name or metadata.
- **Place and coordinates are those of the drawn line's ends** (`pictureEnds`): with start and end hidden, the cut ones, never the true ones. A drive that covered no way has none while hiding.
- **The user's own names come first** ([Places](places.html)); what follows is for an end without one.
- **Place names come from the map's vector tiles** (`places.ts`: source `openmaptiles` of the style, layer `place`), no further service. Only with the switch on does the tile provider see which tiles around the two ends are asked for. Zoom 12 is the first with suburbs.
- **Nearest place by reach:** distance over a reach per class (suburb, village, town, city; a bigger one reaches further), so the village someone is in wins over a city some way off; hamlets and beyond 1.5 reaches name nothing. It is nearest label, not a boundary test. A name missing at either end leaves the line out.
- **Hide start and end, on by default:** 300 m of way, or a fifth of a short drive, is cut from each end of line, ribbon and profile. A drive that passes home again in its middle still shows that pass. The figures stay those of the whole drive.
- **Figures come from the server** (`/api/drives/stats`), never off the drawn line. A missing one is left out.
- **Gaps:** the map pages' chord gate depends on the camera and never fires with the whole drive in view, so the picture breaks the line by the fixes: a silence over 120 s (and over five times the drive's median spacing) with 200 m covered, or a step over 400 km/h that the reported speeds do not bear out. The latter adds no way, which drops a lone far position.
- **Map is a switch, off at first,** for Story and Square; the sticker is transparent. It fills the picture: the `dark` (Night) or `positron` (Day) style of the host the app's map already uses, drawn once offscreen at output size by MapLibre, loaded on first use and removed with its WebGL context. Only with the switch on does that host see which area the picture shows, the hidden ends included.
- **Same projection as the line:** `model.view` is the camera (Web Mercator) computed from the fit that places the track, so the line lies on its road. It is rendered at half size with pixel ratio 2, which doubles roads and labels.
- **The map stays in the background:** no raster relief and no labels but places, those only with "Place names" on; the map is laid over itself (screen at night, multiply by day) so roads and water survive shrinking to a phone; a gradient in the ground colour runs under captions, ribbon and figures; the line's casing is doubled.
- **"© OpenStreetMap · © OpenMapTiles · OpenFreeMap" is on every picture with a map**, as the licences ask. No map to be had (no answer, a missing tile, no WebGL, 20 s): the plain ground, and the sheet says so.
- **Grounds are the user's choice**, not the app's mode: `--km-pic-*` in `theme.css`.
- **Speeds are averaged for drawing:** the line's colour over a line width, the ribbon over 4 px of way; raw fixes bead the line and turn a long day of stopping into a barcode. Stops (2 min or more) get a dot and a notch only when there are at most eight. The top speed figure is the server's, unaveraged.
