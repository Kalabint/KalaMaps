---
title: Traffic flow
parent: Design
nav_order: 12
---

# Traffic flow (`/api/h3-flow`, the Traffic map's Flow view)

The cells show one typical speed per hexagon, both directions of a road mixed. Flow draws the
direction bins the statistics hold: strokes along the roads, each at the speed driven that way.

The cells' hexagon size changes with the tile zoom (`src/lib/shared/h3Resolution.ts`), so a cached
tile of another zoom is no stand-in for a missing one, except while the view crosses from one size
to the next for the first time (`utils/sameSizeRefinement.ts`).

`src/lib/utils/flow/`: `swarm.ts` (field and particles, no map), `strokes.ts` (the drawing),
`flowLayer.ts` (tiles, fields, clock).

## What counts as traffic

Every bin with `min_n` contributions is in the field: 3 for all hours, 1 for one hour, which holds
few of them. Standing time is not filtered out of it. A bin, or a window of bins, with more than
2 s a contribution still steers a particle but says nothing about speed, so parked cars neither
end a road nor slow it (the predictor's `MAX_S_PER_FIX`). A particle starts only on a moving mode
of 5 contributions; where a field has fewer than 20 of those, of 3, and else on any, or one hour
of the day could show roads and report no traffic.

## The walk

Each particle is let loose on a driven road and walks on by itself, with a heading and a speed of
its own. This is the [predictor](path-prediction.html)'s walk as the flow demos draw it: a fan of
60 degrees either side, 25 m ahead (lengths scale with the cells); in each cell there all modes within 60 degrees of the bearing
are summed, so that a road on the border of two bins keeps its evidence; the bearing wins by
agreement, count, little turn and a speed like the particle's. Three contributions make a road;
where no bearing has them, a fan of 90 degrees takes one. The heading moves 0.45 of the way to the
winner, the speed relaxes to the cell's over 8 s, and a particle lives 600 s of driving.

Each step is also moved half way to the middle of its road, which the modes of like direction and
speed beside it show: on a test loop 96.6 % of the walk lies within 6 m of a driven line, against
92.8 % without. A loop of 40 m radius is left for a fast road that passes much closer than 40 m:
the heading lags on so tight a curve, and the road is then the only cell ahead.

Precomputed lines with beads at a fixed interval are not used: where cars crawl, the beads close
up into a comb, and a line shows the choice made once at a fork, not the share that goes each way.

## Drawing

A minute of driving passes each second, true to scale on the ground; slower under 0.8 m a pixel,
where that would race, and faster over 13 m, where it would stand. Every step is one instance in a
ring buffer in a custom MapLibre layer. It shows as the particle passes along it and goes out by
6 % a picture, so a picture uploads only the new steps, and panning and zooming keep the strokes.
Particles go on over a new view or hour. They run while Flow is on, with no button to stop them,
and stop while the page is hidden; under `prefers-reduced-motion` one moment stands and no frame
is asked for. The map under them is the dark palette, whatever the map preference says
([Map look](map-look.html)), with no wash over it: a washed bright map keeps black place names on
dark grey. The scale is the app's Turbo scale with its dark end lifted, or crawling traffic would
be invisible on that ground.

At street zooms the bearing is the mean of the movement in the bin, not the bin's centre: bins are
25 to 33 degrees wide, which shows as kinks, and `km_dir_bins` per cell costs more than the rest
of the query. The r10 rollup has no movement sums and takes the centre.
