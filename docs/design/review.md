---
title: Review
parent: Design
nav_order: 18
---

# Review

`/statistics/review?device=&period=YYYY-MM|YYYY`: a month or a year of one device. Code: `server/storage/review.ts` (reads and figures), `shared/review.ts` (periods, answers), `shared/stays.ts` with `PlaceTimes.svelte` (time at places), `picture/reviewTrack.ts` (geometry of the ways), the page with `ReviewMap.svelte`.

## Figures

- **Drives are Pulse's** (`PULSE_TRIPS_SQL`), so distance, drives, time and days are those of the Drives list. Time at the wheel is the sum of the drives' durations.
- **Hours** are time on the move per local hour (3 km/h and more, silences of a trip gap left out), shown as an average day of the kind, so five weekdays and two weekend days compare.
- **The period before** is given only where the device's first record lies before it, and only that: a gap inside it is not detected. A running period is set against as many days of the one before, up to the same time of day; where that one is shorter, against nothing.
- **New ground** is `km_device_hour_cells`, as on Pulse's "Explored" (cells of UTC hours): missing for a device without statistics and where the records begin inside the period.
- **Usual place:** the most frequent spot drives start and end at (ends within 300 m are one). "Furthest away" is measured from it over the 512 m tier; the period before from the same spot.

## Time at places

- **A stay is the time between two of Pulse's drives**, from the end of one to the start of the next, so a stop shorter than the trip gap is none. It is taken from the month digests: no other read of `km_pruned`, and no rollup or table, which would be a second copy of what a drive is, to rebuild on every reprune.
- **Both ends must be one spot** (300 m). Where the next drive starts elsewhere the device was moved without a record: an arrival with no end and a departure with no arrival, both listed and in no total or average. The first drive on record has no arrival either. A silence with the device still at the spot counts as standing.
- **A stay crosses months.** The month after the period is read with it, and further months both ways until one holds a drive. The answer of a period that is over is kept only once a later drive has ended its last stay.
- **A total is the part inside the period**, a single stay shows its real times. The last one counts to now, and only from a trip gap after the drive on: sooner it may still be going on.
- **Rows:** the user's own place decides first (`placeAt` on where the device stood), then spots of 300 m. A spot without a name has a row from 3 stays or a day in all, the rest are "Other stops". Names are applied to the stays when they are shown, so a new name needs no reload.
- **Usual times** are the middle value of at least 3 arrivals or departures, weekdays and weekends apart, on a day cut at its widest empty stretch (23:50 and 00:10 make midnight).

## Reads

- No rollup holds drives or days, so a period is read month by month from `km_pruned` at full detail. The months of the period and of the one before are one queue, three at a time: two statements each, so a review holds at most 6 of the pool's 30 connections. Requests that ask for the same open history at the same moment share one read. A closed month, a closed period's answer and a closed period's track are kept in memory, dropped when a reprune, rebuild or backfill job touches them and after an hour (an import reports no job). A running month is read every time.
- **The track** comes from the 128 m tier for a month and 256 m for a year, one tier coarser for as long as it has more than 60,000 points.
- **The map stops short of the fold** on a phone: the first tiles' label and the top of their value show above the bottom menu, so the page is seen to go on without an arrow or a hint text.

## The ways

- **Counted per place, not stacked translucent:** both were drawn over the same data. Translucent lines saturate after a few passes, so a commute and a daily errand look alike; a count per grid cell on a log scale keeps four steps apart, on both grounds, and draws a stretch driven fifty times once.
- Brighter (on a bright ground deeper) and wider is more often. Speed colours are not used: this is not a speed.
- The camera fits where the device mostly was (4 % of the way's length left out on each side); "All" appears only where the whole track is noticeably larger.
- Days are Turbo by distance. Empty outline: no data; quiet fill: on record, no drive.

## Picture

The drive picture's sheet, layouts and drawing (see [Drive picture](drive-picture.html)): the ways in place of the line, the days in place of the speed ribbon.

- Device name, place names and map are the drive picture's switches, off at first.
- **"Hide where it starts and ends most often", on at first** and remembered apart from the drive's switch: the usual place and every place with a fifth of all starts and ends are cut out with a 600 m circle whose centre is snapped to a 400 m grid, so the hole does not point at the address. Rarer ends stay.
- "Place names" reads "From A as far as B" through `lookupPlaces`; both spots are points of the drawn ways, so a hidden place is named from the edge of its hole. The user's own names come first and are looked up at the true spots, hidden or not, as the drive picture does: a name gives no position away. The page names the usual place the same way.
- The page's map is dark or bright by the Map preference (`mapDark`), like every base map.
