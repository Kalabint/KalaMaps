---
title: Traffic flow
parent: Design
nav_order: 12
---

# Traffic flow (`/api/h3-flow`, the Traffic map's Flow view)

The cells show one typical speed per hexagon, both directions of a road mixed. Flow draws the
direction bins the statistics hold: streams along the roads, each at the speed driven that way.

The cells' hexagon size changes with the tile zoom (`src/lib/shared/h3Resolution.ts`), so a cached
tile of another zoom is no stand-in for a missing one, except while the view crosses from one size
to the next for the first time (`utils/sameSizeRefinement.ts`).

`src/lib/utils/flow/`: `streams.ts` (the walk and the deck buffers, no map), `flow.worker.ts`,
`flowLayer.ts` (tiles, rebuilds, clock), `flowTripsLayer.ts` (the particles).

## What counts as traffic

A bin is left out when its mean is under 5 km/h (the ingestor's own dwell limit) or it holds more
than 15 s per contribution. A res-12 cell crossed at 5 km/h takes about that long, so more is
standing time. The predictor's gate (`MAX_S_PER_FIX`, 2 s per fix) is far stricter: it guards a
speed it steers by, and here it would remove the slow traffic the view is there to show. What is
left of a parked car is one cell, which a running median of five steps along the line removes.

## The walk

The [predictor](path-prediction.html)'s walk. A step looks into a fan of 60 degrees either side,
takes in each cell there every mode that points towards it, and chooses **one**: by agreement,
count, little turn and a speed like the walker's. A mean of the modes around a step bends a
motorway towards the ramp beside it and draws straight strokes across an interchange. Modes of
three contributions or more lead; thinner ones only where no such mode answers. On the res-12
cells a fan that finds nothing looks twice as far, so one missing cell does not end a road; on
res 10 that lands on neighbouring roads and is left out. Only modes of the
same direction and speed then pull the line towards the middle of the road. A road that ends on a
through road turns into it. The line ends where nothing answers, where two steps in a row are on
lines already drawn, or where it comes round. A line starts on a mode of two contributions or more, the
busiest first, so a cap drops the quietest roads. Where an opposite mode runs within one spacing, each direction is moved to its right: GPS
scatter is wider than the lanes are apart. Every length scales with the cell spacing, so the same
walk serves the zoomed-out cells.

One interchange, lines against the fixes driven through it:

| walk | streams | within 6 m of a driven line | driven lines covered |
|---|---|---|---|
| mean of the cells around each step | 109 | 94.8 % | 98.8 % |
| one mode per step | 43 | 94.2 % | 96.8 % |

Quiet roads have too few fixes close enough together to compare a line with, so their lines lower
the share on a driven line without being off the road.

At street zooms the bearing is the mean of the movement in the bin, not the bin's centre: bins are
25 to 33 degrees wide, which shows as kinks, and `km_dir_bins` per cell costs more than the rest
of the query. The r10 rollup has no movement sums and takes the centre.

## Drawing

The timestamps are screen seconds (0.9 px/s per km/h at any zoom), in units of the particle's
period, and the shader takes a particle's age modulo 1. One line so carries a particle every
period with no repeated geometry and no seam, and a frame is a map repaint with one uniform. The
busier half of the roads get wider lines and shorter periods. The streams move while Flow is on,
with no button to stop them; under `prefers-reduced-motion` they stand as strokes with longer
tails, which still show the way, and no frame is asked for.

Each build has its own layer ids, so the overlay's fade crosses it over the one before. The map
under the streams is the dark palette, whatever the map preference says ([Map look](map-look.html)), with no
wash over it: a washed bright map keeps black place names on dark grey. The scale is the app's
Turbo scale with its dark end lifted, or crawling traffic would be invisible on that ground.
