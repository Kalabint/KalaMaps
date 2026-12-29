---
title: Drive picture
parent: Design
nav_order: 15
---

# Drive picture

The Share button beside a drive's links (`TripLinks`) opens one sheet (`ShareSheet.svelte`) with the tabs Link ([Sharing](sharing.html)), Picture, Video and GPX, opening on Picture until another is picked: an image or a short video of that drive to send, or its GPX file. The live position has only the link, a review ([Review](review.html)) the picture and the video. Code: `src/lib/picture/` (`track.ts` breaks, thinning; `model.ts` layout; `draw.ts` canvas; `basemap.ts` the map; `timeline.ts`, `film.ts`, `reviewFilm.ts`, `record.ts` the video) and `SharePicture.svelte`, loaded with the first of those three tabs.

## Decisions

- **Drawn in the browser.** The picture goes nowhere until its maker sends it.
- **What it carries is its maker's choice,** remembered on the device: "Device name", "Names of my places" and "Map" are on at first, "Coordinates" off. Every switch is offered in every format and does what it says. The first two are one value each with the link's switches of the same words.
- **From 700 px the sheet is two columns:** the preview edge to edge, 9:16 of the dialog's height so that no format moves anything, and the choices beside it, on the Link tab too (which drive the link is for). Its notes stand under the buttons at every width: over the preview they hid the mark and the credits.
- **The device's name is the headline,** with date and time in one line under it; switched off, the date is. A long name takes two lines and shrinks, it is never cut. The time is the drive's start and end (an end on another day names it), and that line shrinks too, so the end is never cut off.
- **The device's name leads the file name** of picture, video and GPX ("Van 2026-11-14.gpx"); place names follow the date. Switched off, none of it is in the pixels, the file name or metadata.
- **Place and coordinates are those of the drawn line's ends** (`pictureEnds`).
- **The user's own names come first** ([Places](places.html)); what follows is for an end without one.
- **Place names come from the map's vector tiles** (`places.ts`: source `openmaptiles` of the style, layer `place`), no further service. Only with the switch on does the tile provider see which tiles around the two ends are asked for. Zoom 12 is the first with suburbs.
- **Nearest place by reach:** distance over a reach per class (suburb, village, town, city; a bigger one reaches further), so the village someone is in wins over a city some way off; hamlets and beyond 1.5 reaches name nothing. It is nearest label, not a boundary test. A name missing at either end leaves the line out.
- **Figures come from the server** (`/api/drives/stats`), never off the drawn line. A missing one is left out.
- **Gaps:** within a drive every fix is joined ([Drives](drives.html), `droveOn`). The line breaks only where a window holds more than one drive: a silence over 15 min with more than 200 m between its ends.
- **The map fills the picture:** the `dark` (Night) or `positron` (Day) style of the host the app's map already uses, drawn once offscreen at output size by MapLibre, loaded on first use and removed with its WebGL context. Only with the switch on does that host see which area the picture shows.
- **The sticker has round corners with the map and is transparent without it,** then in one ink with an outline, dark by night and bright by day, to lie on a photo.
- **Same projection as the line:** `model.view` is the camera (Web Mercator) computed from the fit that places the track, so the line lies on its road. It is rendered at half size with pixel ratio 2, which doubles roads and labels.
- **The map stays in the background:** no raster relief and no labels but places, those only with "Names of my places" on; the map is laid over itself (screen at night, multiply by day) so roads and water survive shrinking to a phone; a gradient in the ground colour runs under captions, ribbon and figures; the line's casing is doubled.
- **"© OpenStreetMap · © OpenMapTiles · OpenFreeMap" is on every picture with a map**, as the licences ask, after "Data provided by KalaMaps"; without a map story and square name the data alone, the sticker nothing (with one it has the full line like them). No map to be had (no answer, a missing tile, no WebGL, 20 s): the plain ground, and the sheet says so.
- **Grounds are the user's choice**, not the app's mode: `--km-pic-*` in `theme.css`.
- **Speeds are averaged for drawing:** the line's colour over a line width, the ribbon over 4 px of way; raw fixes bead the line and turn a long day of stopping into a barcode. Stops (2 min or more) get a dot and a notch only when there are at most eight. The top speed figure is the server's, unaveraged.

## Video

- **The picture moving, not a second design:** same model, layouts and switches; the last 2 of its 12 s are the picture. A review has its own film over the same ([Review](review.html)). No sticker format: a video cannot be transparent on every phone.
- **A drive's time is the time driven**, over 10 s: a stand or silence (under 3 km/h over the ground between fixes) lasts at most 0.35 s, all of them together 2.5 s, and none opens or closes the video.
- **The distance counts to the picture's own figure** by the share of the drawn line reached. The other figures stand from the start.
- **Recorded by `MediaRecorder` from the canvas**, in real time: MP4 (H.264) where the browser records it, else WebM; neither, no choice shown. WebCodecs would be faster but needs a container writer, a package.
- **720 px across.** With the CPU slowed fourfold in a desktop Chrome, 1080 recorded about 13 frames a second, 720 24 to 27.
- **A stall is a still, not a lost video:** the video's clock runs on by 100 ms per frame at most, so the drive goes on where it stood and the file gets longer. A page sent to the background discards the recording, which starts over.
- **The file carries no name or place** in its metadata; the browser writes a recording time.

## GPX

- **The third kind is the drive's record, not its picture:** whoever may see the device saves one drive as a file other tools read. It takes the stored positions (`/api/drives/export`, [Data flow](../dataflow.html)), not the drawn ones: those are thinned for the screen. The line art stays as the preview, to show which drive it is.
- **Its switches say what the file carries:** all are on at first, the other stored values too, and the device's name follows the one choice of link and picture. Off, the name is in neither the track nor the file name, the endpoint's included.
