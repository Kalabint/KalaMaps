---
title: Review
parent: Design
nav_order: 18
---

# Review

`/insights/review?device=&period=start/end`: a range of days of one device, the present calendar month unless picked. Code: `server/storage/review.ts` (reads and figures), `shared/review.ts` (ranges, answers), `shared/stays.ts` with `PlaceTimes.svelte` (time at places), `picture/reviewLoad.ts` and `picture/reviewTrack.ts` (the ways), the page with `ReviewMap.svelte`.

## The range

- **One date selection in the app:** `TrackRange` with its presets and date panel, on the page (at the head of `DevicePanel`) and in the sheet of picture and video. The address holds it in the app's `period=` form; its days are the viewer's. "Month" and "Year" among the presets are the last 30 and 365 days, not calendar ones.
- **A month, a year and the whole record are recognised,** not separate kinds: they set the title and what an arrow steps by (a month, a year, else the range's own length). The arrows step without opening anything; a month or year step in the date panel keeps a month's end a month's end.
- **The whole record** is a range from the first day on record (or earlier) to today, or from the "All" preset's start. It begins at the first fix, has no range before and no new ground, and every cell of it would be new.

## Figures

- **Drives are Pulse's** (`PULSE_TRIPS_SQL`), so distance, drives, time and days are those of the Drives list. Time on the move is the sum of the drives' durations.
- **Hours** are time on the move per local hour (3 km/h and more, silences of a trip gap left out), shown as an average day of the kind, so five weekdays and two weekend days compare.
- **The range before** (the same kind, else as many days right before) is given only where the device's first record lies before it, and only that: a gap inside it is not detected. A running range is set against as many days of the one before, up to the same time of day; where that one is shorter, against nothing.
- **New ground** is `km_device_hour_cells`, as on Pulse's "Explored" (cells of UTC hours): missing for a device without statistics and where the records begin inside the period.
- **Usual place:** the most frequent spot drives start and end at (ends within 300 m are one). "Furthest away" is measured from it over the 512 m tier; the period before from the same spot.

## Time at places

- **A stay is the time between two of Pulse's drives**, from the end of one to the start of the next, so a stop that cuts no drive ([Drives](drives.html)) is none. Stays are worked out from the stored drives: no table of their own, which would be a second copy of what a drive is, to rebuild on every reprune.
- **Both ends must be one spot** (300 m). Where the next drive starts elsewhere the device was moved without a record: an arrival with no end and a departure with no arrival, both listed and in no total or average. The first drive on record has no arrival either. A silence with the device still at the spot counts as standing.
- **A stay crosses months,** so the drives on either side of the period are read too (see Reads).
- **A total is the part inside the period**, a single stay shows its real times. The last one, only from a trip gap after the drive on (sooner it may still be going on), counts to the device's newest position (`until`), not to now: a silent device may be anywhere, and counted to now it gathers hours, nights and a "Home" for years. Not heard from after arriving, its length is unknown and it is still one stay. The newest position, not `km_devices.last_fixtime`, which is the last contact and can be years later. A silence between two drives counts, since the device is at the same spot on both sides.
- **Rows:** the user's own place decides first (`placeAt` on where the device stood); places of one name with a centre inside the other's circle are one row, since two "Home" cannot be told apart in a list. Then spots of 300 m. A spot without a name has a row from 3 stays or a day in all, the rest are "Other stops". Names are applied to the stays when they are shown, so a new name needs no reload.
- **Usual times** are the middle value of at least 3 arrivals or departures, weekdays and weekends apart, on a day cut at its widest empty stretch (23:50 and 00:10 make midnight).

## Reads

- **A long range reads much once:** Pulse's kept days check the stamps of every fix time of the device in the range from the index, and days never computed are read in pieces and kept.
- **Drives and driving time are Pulse's,** from the stored days ([Drives](drives.html), "Kept"): one window over the period before, the period and the month after. For a stay across an edge, further back or on in windows that double until one holds a drive.
- **Hours are Pulse's quarter hours:** the time up to a fix counts in the hour of the fix before it.
- **Nothing is held in memory.** The farthest point is an index-only read of `km_pruned_d7_i` for one device, asked as `d_log2 >= N`: it gets the btree as it is, and named tiers make it read the table.
- **The map stops short of the fold** on a phone: the first tiles' label and the top of their value show above the bottom menu, so the page is seen to go on without an arrow or a hint text.

## The ways

- **Counted per place, not stacked translucent:** both were drawn over the same data. Translucent lines saturate after a few passes, so a commute and a daily errand look alike; a count per grid cell on a log scale keeps four steps apart, on both grounds, and draws a stretch driven fifty times once.
- **The track is Replay's** (`picture/reviewLoad.ts` on `LodTrackLoader`): a skeleton of the range (128 m up to two months, 256 m up to two years, 1 km beyond, a tier or two coarser over 60,000 points) and patches for what the map or a picture frame shows. The skeleton is asked as a box round the world, since a window without one is cut to 10,000 points: ten years at 32 km, most short drives gone. Frames and the main area come from the skeleton, so a patch never moves the camera.
- **The grid is the tier's distance** at the zoom shown (`bracketMetres`), so points and cells are of one grid: of the zoom the map has settled at, counted in a worker with the former lines staying until then, of the frame in a picture and a video. Places are counted on 120 m at the finest.
- **A way stays a line at any grid:** it goes through one spot per cell, the same for all ways, and only a stretch between two spots that is drawn already is left out. Leaving out by cell pair alone broke a way into dashes where the cell was wider than the steps between its points.
- Brighter (on a bright ground deeper) and wider is more often. Speed colours are not used: this is not a speed.
- **Main area:** the page's map, the picture and the video fit where the device was on most of its days (`framesOf`): each side reaches as far as all but a tenth of the driven days stayed within, and the usual place is inside. Days count, not length, so one trip of 900 km does not turn a year into half a continent, two regions lived in both show, and with fewer than 10 driven days nothing is left out. "Everything" (a button on the page, a switch in the sheet) is there only where the whole track is noticeably larger; the figures count the far trips either way.
- **A view set by hand is the frame.** A gesture on the map tells the page its bounds; picture and video offer it as "This view", preset, fitted into each format's track box so that what was in sight stays. It holds over another range, which is what two years are compared in; the round button and another device drop it, and while it holds no new bounds move the camera.
- **One calm change per range:** what is shown stays, dimmed, until its successor is there, lines and figures each on their own; blanking them moved the foot and fitted the map twice. "All" and "Picture" wait for both, so a picture is never a mixture. The camera moves on new bounds and on a resize, not on the page's padding alone.
- **Days or months by length:** a calendar of days up to 371 (under each other up to 62, across beyond), then a row per year with a cell per month on a Turbo scale with a knee of 100 km. A cell opens its month, the year its year. The picture carries the same days or rows.
- Days are Turbo by distance, straight up to about 10 km and a logarithm above (`picture/calendar.ts`), so the many short days stay apart beside the few long ones. Empty outline: no data; quiet fill: on record, no drive.

## Picture

The drive picture's sheet, layouts and drawing (see [Drive picture](drive-picture.html)): the ways in place of the line, the days in place of the speed ribbon.

- Device name, names of places and map are the drive picture's switches, on at first.
- With "Names of my places" on it reads "From A as far as B" through `lookupPlaces`; both spots are points of the drawn ways. The user's own names come first and are looked up at the usual place itself and the far end. The page names the usual place the same way.
- The page's map is dark or bright by the Map preference (`mapDark`), like every base map.

- **The sheet of picture and video offers the range** (`TrackRange`). The page holds it: a pick there changes the page and its address. Until the figures and ways of the new range are both there the former picture stays, dimmed, without "Share" and "Save", and a video under way is begun anew.

## Video

`picture/reviewFilm.ts`: the picture moving, with the recording, size and sheet of the drive's ([Drive picture](drive-picture.html), "Video").

- **Time goes by days** (by months where the calendar shows months; a single day has no video), not by the time driven: a month of commuting would be nights and standing. Each day has a share of the 10 s, more the longer it was on the calendar's scale, a little also without a drive. A running range ends today.
- **The day being driven grows in the text colour** and then fades into the web, so what a day added can be seen. In a year about a dozen days glow at once.
- **A day's ways are in the class their places have reached by then**, on the scale of the whole range (`countWaysBy`), so the web ends as the picture's. A day belongs to the runs that start on it, one over midnight to its first.
- **The web is one layer drawn once per day**, its rims laid under all of it, so a later day's rim cuts no line. No canvas per day. With the CPU slowed fourfold in a headless Chrome on a busy desktop, an invented year (800 runs, 20,000 points) takes about 1 s before recording starts and paints 29 to 30 frames a second.
- The line under the headline carries the running date; the distance counts to the picture's own figure, with its decimals, by the days gone and the share of the day under way.
- **The page's "Picture" and "Video" say which tab the sheet opens on.** A tab tapped there is not kept: the kept tab is the drives'.
