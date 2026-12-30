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

`src/lib/utils/flow/`: `view.ts` (the view's ground and its tiles), `swarm.ts` (field and
particles, no map), `engine.ts` (tiles, clock-free; what `flow.worker.ts` runs), `strokes.ts` (the
drawing), `flowLayer.ts` (the map side: view, clock).

Flow starts at map zoom 10. From zoom 12 it reads the res-12 cells, of the chosen hour; below
that res 10, all hours.

## What counts as traffic

Every bin is in the field, also one seen once (`min_n` 1): the walk asks for three contributions
first and takes one where no bearing has them. From three up, ways ended where the field did. A view
of a city weighs about twice as much for it (1.2 MB packed against 0.6 MB for a city at zoom
12.2). Standing time is not filtered out of it. A bin, or a window of bins, with more than
2 s a contribution still steers a particle but says nothing about speed, so parked cars neither
end a road nor slow it (the predictor's `MAX_S_PER_FIX`). A particle starts only on a moving mode
of 5 contributions; where a field has fewer than 20 of those, of 3, and else on any, or one hour
of the day could show roads and report no traffic.

## The walk

Each particle is let loose on a driven road and walks on by itself, with a heading and a speed of
its own. This is the [predictor](path-prediction.html)'s walk: a fan of 60 degrees either side, 25 m ahead (lengths scale with the cells); in each cell there all modes within 60 degrees of the bearing
are summed, so that a road on the border of two bins keeps its evidence; the bearing wins by
agreement, count, little turn and a speed like the particle's. Three contributions make a road;
where no bearing has them, a fan of 90 degrees takes one. The heading moves 0.45 of the way to the
winner, the speed relaxes to the cell's over 8 s. A particle lives 3,600 s of driving, a minute on
the screen, which only ends those that go in circles.

So that ways are long, one that replaces an ended particle is first walked backwards, the same
walk against its heading, to where its road begins (at most 1,800 s of driving, or to the edge of
the view), and drives that way back to where it was picked before walking on. Walking on from the
beginning instead takes the busier branch at every fork and leaves side roads and the middle of the
map thin. The first of a view, those moved to new ground and those of a tile just arrived start
where they were picked, or the middle of the map would be empty at first.

Where the road breaks off, mostly a tunnel, it is looked for further ahead, within 14 degrees of
the heading: up to 3 km from 50 km/h on, up to 150 m below, and only a road driven at half to twice
the particle's speed. The particle takes the time it needs and no stroke is drawn: a straight
stroke over a gap would show a road that is not there. Walks back and looks over gaps have a budget
in each answer; the rest wait for the next.

Each step is also moved half way to the middle of its road, which the modes of like direction and
speed beside it show: on a test loop 96.6 % of the walk lies within 6 m of a driven line, against
92.8 % without. A loop of 40 m radius is left for a fast road that passes much closer than 40 m:
the heading lags on so tight a curve, and the road is then the only cell ahead.

Precomputed lines with beads at a fixed interval are not used: where cars crawl, the beads close
up into a comb, and a line shows the choice made once at a fork, not the share that goes each way.

## Where it runs

Tiles, field and particles live in a worker; the main thread tells it the view and, ten times a
second, asks for the steps up to 0.5 s ahead of its clock, and only draws. The lead is twice the longest
wait for an answer seen while tiles are built (240 ms). On the main thread the
walk cost 7.6 to 7.8 ms a picture beside the map's own 9 to 10 ms (60 Hz, 1920 x 993, pitch 60),
so a drag missed most pictures, and parsing and building the field came on top. A late answer
means later strokes, never a blocked map; a particle that is behind the clock leaves a gap rather
than making the missed steps.

Positions are Web Mercator throughout. Cells are looked up in a fixed lattice over the world,
2^20 buckets across at res 12 and 2^17 at res 10, in a dense grid per tile: a bucket is about
twice the reach of a lookup, so 4 buckets answer at our latitude and more are searched further
north, where buckets shrink in metres.

The view is the ground polygon of the screen, grown by a fifth. A tilted view's far edge is cut
where a pixel across it covers more than 60 m (or twice what it does mid-screen, far out): its
bounding box reaches far past what is seen, and most particles walked off screen. Particles start
inside the polygon only and are let go outside it, 30 to 500 (phone 220): one per 110 starting
places at res 12 and one per 38 at res 10, which lights the map about alike either side of zoom 12. While tiles of the view are missing the number is not known and the swarm is not made smaller;
after that it comes down as particles end, none is cut off. Ground a view newly shows gets its
share at once: as many starts are drawn as particles walk, and those outside the view before
move particles there; across a change of hour or tile zoom this waits for the new tiles. Tiles are those the polygon touches, at most 48.

Each tile counts as soon as it arrives, and takes its share of the particles at once: the server
takes a quarter to a whole second a tile, and waiting for the slowest one left a view empty. They
are asked for from the middle outwards, 6 at a time (HTTP/1.1), then the ring around the view; the
worker keeps 120. The view is looked at during a drag too. After a change of hour or tile zoom,
and until the new field has all of the view's tiles, particles walk the field before wherever the
new one has no tile yet.

## Drawing

A minute of driving passes each second, true to scale on the ground; slower under 0.8 m a pixel,
where that would race, and faster over 13 m, where it would stand. Every step is one instance in a
ring buffer in a custom MapLibre layer. It shows as the particle passes along it and goes out by
6 % every sixtieth of a second, so a picture uploads only the new steps, and panning and zooming keep the strokes.
They run while Flow is on, with no button to stop them, and stop while the page is hidden; under
`prefers-reduced-motion` one moment stands and no frame is asked for. The map under them is the
dark palette, whatever the map preference says ([Map look](map-look.html)), with no wash over it:
a washed bright map keeps black place names on dark grey. The scale is the app's Turbo scale with
its dark end lifted, or crawling traffic would be invisible on that ground.

At street zooms the bearing is the mean of the movement in the bin, not the bin's centre: bins are
25 to 33 degrees wide, which shows as kinks, and `km_dir_bins` per cell costs more than the rest
of the query. The r10 rollup has no movement sums and takes the centre.
