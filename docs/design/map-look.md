---
title: Map look
parent: Design
nav_order: 16
---

# Map look (bright and dark base map)

The base map follows the app's mode, or the `mapLook` preference where that is not `app`
(`mapDark` in `src/lib/theme.ts`). `src/lib/utils/mapPalette.ts` owns what dark looks like;
`createKalaMap` mounts it on every map it makes. The Review's map draws a quiet style of its
own, day or night by the same `mapDark`.

- **One style, two palettes.** The dark form is the tile host's style with other paint values,
  not a second style: loading another one drops every source and layer the tools have added, and
  moves labels and roads. A switch sets paint properties on the style's own layers only.
- **Dark from the first frame:** the style is changed before the map gets it (`transformStyle`).
  The bright map gets the style untouched.
- **A table by layer id**, and for layers it does not know (the style is not ours and may grow) a
  rule that turns lightness round. Images (sprite icons, patterns, relief) are dimmed, not
  recoloured.
- **Roads are nearly grey**, lighter than the ground, motorway first: the speed colours lie on
  them.
- **Track casings turn light.** On the dark ground the two ends of the Turbo scale have next to
  no contrast (0 km/h 1.03, 200 km/h 1.40), and a black casing adds none. A deck layer config
  marked `casing` changes colour in `DeckGLOverlay` (`onDarkMap`, `trackLine.ts`). Data colours
  never change: the legend stays true.
- **Lines without a casing get a grey edge** (contrast 4.9 to the ground, 5.1 to 0 km/h, 3.5 to
  200 km/h): Replay and the shared page (`darkEdge`), with a core of at least 3 px. What is ahead
  of the playhead has a fainter edge and core. A wide soft halo was louder for no gain; a near
  white edge glares on a thin line.
- **The forecast's casing takes the same grey**, each vertex keeping its alpha. A light one shows
  through the translucent core and turns its colours pale.
- **The point cloud gets no edge:** it is drawn as on the bright map.
- **The points of all tiles have one order** (`pointOrder.ts`), on both maps: a depth per point,
  scattered from its time, so it is the same in every tile and at every zoom. Drawn tile after
  tile, one tile's pile lay over the next one's and showed the border as a straight edge. The
  order must say nothing about speed: by the colour's brightness, 100 km/h lay in front of
  everything and a motorway zoomed out read as that. The discs are opaque, as a see-through one
  with depth hides what is behind it; a cap on their size does not remove the edge. Off while
  extruded columns are on the map, which the points' depth would cut into.
  A tile's points fade by alpha (`tileFade.ts`) at the depth their own disc gives them: a depth
  by the faded alpha moves a tile to the front in the frame its fade ends. What is opaque is drawn
  before what is fading, or a fading point keeps out an opaque one behind it.
- **The place dots** of villages, towns and cities are a black image in the style; the dark map
  names a light one of its own (contrast 7.4; black has 1.3).
- **Darkening by tools** (`darkening.ts`) is chosen on the bright map; the dark one gets a share
  of the level.
- **Fog of war is a light fog, not a dark veil** (`fogCover.ts`): a dark one cannot be told from
  the dark map. Only there the ground in its opening is brighter, in its own colours; the bright
  map needs no lift.
  - Where the device keeps up, the fog has depth (`fogVolume.ts`): rays march through a low layer of
    swells at half the canvas' size, and nothing drifts or is drawn at rest. The app chooses, with
    no setting (`fogPace.ts`): three windows in a row of 40 intervals between pictures of the moving
    map, each with a median under 45 pictures a second, change to the flat, drifting fog as the
    movement ends; one window that keeps up ends the judging for the page. A page's first window is
    its worst, as everything loads. The flat one comes up under the other first, which then fades
    out, so no closed ground shows. The browser remembers the verdict for a day: a phone in battery
    saving or a hot one gets another try. While judging, every picture is asked for, or a slow drag
    would pass for a slow device. At 1305 x 640 on a desktop card both have a median of 16.7 ms,
    panning and zooming; zooming, the 95th percentile is 33.3 ms with depth and 16.8 ms flat.
  - Each octave of the flat fog's second sheet is bent by the same octave of the first, in cells of
    the ground. A bend of so many screen px does not grow with the ground, and the fog slid over it
    while zooming.
  - The opening follows the logarithm of the heatmap's density, so its edge stays soft however
    many drives lie on a road.
  - The flat fog's drift draws 15 pictures a second past MapLibre's own loop (asked through
    `triggerRepaint` it gave 54, as MapLibre answers a picture within 300 ms of a label placement
    with full speed), without counting the density again. It stops on a hidden page and with
    reduced motion.
  - Measured on real data at 2560 x 1272 while zooming: 53 pictures a second with the fog, 55
    without.
  - The brush is small (`FOG_DEFAULTS`), so that one fix opens its road and not the quarter. It is
    wider again where the fixes of a fast drive lie far apart on screen, and the edge moves at most
    0.65 of the radius, or the swells push the opening off a narrow road.
  - It takes the same tiles as the track points (`roundZoom`: deck.gl rounds the zoom, MapLibre
    floors it). Tiles two levels coarser loaded faster, but their fixes lie four times as far apart,
    which a small brush shows as beads.
  - Points and fog have one store in front of the endpoint (`trackTiles.ts`): a URL is asked once, and
    a layer switched on later has at once what the other one holds. The browser's cache alone left two
    loaders, one of them always ahead. The fog reaches it through a MapLibre protocol.
  - Neither shows first: the fog takes a tile once the points have unpacked it (the slower of the two),
    its easing and the points' fade in run over the same time. With nothing shown yet both fill tile
    by tile, the points' tile once the fog has drawn it (3 s at most): waiting for the whole view of a
    long period left an empty map under closed fog for seconds. A new period or device set keeps the old picture in both until the new one is whole
    (the fog's heatmap cannot swap tile by tile; the points wait 3 s for it at most), for 8 s; then
    both go over to tile by tile. Neither waits for the other's failed tile.
  - A resting view fetches, at low priority and two at a time, the tiles of one level further out and
    those around it into that store: beyond the tiles already there the fog is closed, with a
    straight edge. Not on a data-saving connection.
  - The opening eases (time constant 400 ms) in a picture of its own, carried on the ground from the
    last view to this one: MapLibre shows a parent tile until it can swap in all of its children at
    once, and squares jumped. Without half float, or with reduced motion, the density is drawn as it
    is.
  - Measured on real data while zooming out from a street view, flat and tilted: between two
    pictures of a standing camera, the largest mean change of a 64 px block is 10 to 18 grey levels
    with the easing and 41 to 43 without.
- **A tool that draws light holds the map dark** while it is on, whatever the preference: Heatmap
  and Flow ([Traffic flow](traffic-flow.html)). A washed bright map keeps black place names on dark
  grey. `groundHold` in `darkening.ts` decides it for both. Fog of war keeps the preference: its
  fog is told from either map.
- **Controls on the map follow the map**, not the app: zoom, scale, attribution and the address
  search. The search is the app's own and takes its colours from the theme, so `theme.css` sets
  its `color-scheme` from the map.
- The drive picture draws its own map ([Drive picture](drive-picture.html)) and does not follow.

## Layers panel and dates

- **Show one:** Tracks, Heatmap, Traffic map and Travel-time colour the same roads on the same
  blue-to-red scale, each with another meaning, and drawn together one covers the other. Fog of war
  and Place names go with any. A tool's `rank` says which kind it is (`layerRules.ts`).
- **An address naming several keeps one:** Travel-time, then Tracks, Traffic map, Heatmap, the one
  that lay over the others. The address is written back without a new history entry.
- **The date range is always there:** whatever layers are on, so that switching one moves nothing
  above the rows. Tracks, Heatmap, Fog of war and Passes read it; the Traffic map (cells and flow)
  and Travel-time read all recorded data. On the computer the closed panel keeps one line with the
  range; it does not count as covering the map for the camera, also while its dates are open.
- **A line that comes and goes keeps its place** (loading, hints, states), or shares one that is
  there anyway. A layer's controls open under its row and move the rows below.

## Tiles under a wheel zoom

- **Track points:** while the wheel turns, a level that a drawn coarser tile covers is not asked
  for until the wheel rests; a level passed on the way is not asked for at all
  (`wheelLevel.ts`). A single notch holds nothing back. No tile drawn over the spot, as at the
  rim of a zoom out: asked at once.
- **Heatmap:** a tile waits through any wheel zoom, and one the map cancels meanwhile is never
  asked of the server. The map shows its loaded tiles stretched; the rim of a zoom out fills
  once the wheel rests.
- **Fog of war:** not held. Holding its source spared requests, but the picture at rest came
  later.

## Loading indicator

One indicator names the layers that are loading (`MapLoadingChip`), Flow's among them as Traffic.
It sits in the free middle of the top bar, by what was just touched, and is cut with an ellipsis
so that the icons never move. The Insights layout has no top bar: there it is in the notice pill.
Track points and fog of war come from the same tiles and have one name, "Tracks", while either
waits for tiles of the view; "Fog of war" while the fog is on alone.

## Notice pill

One message at a time (`lib/notices`): blocking, degraded, local, hint, loading, the worst first.
Hints and loading are no alarm: the surface's own colours and `role="status"`. A double click
hides a message until it is raised again, the loading one stays. Over a map the pill sits in the
lower middle of its free part and above what it would cover (`place.ts`, `use:noticeClear`);
without a map, above where a phone has its bottom menu.
