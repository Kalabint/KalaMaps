---
title: Track LOD viewport patches
parent: Design
---

# Track LOD viewport patches (trip-replay / tripshare)

Decision record. Replaces the single-fine-window refinement in
`LodTrackLoader` with bbox-keyed fine patches. Target: the viewport shows the
most detail the budget allows inside the current bbox, previously-refined
regions stay refined until evicted, and client memory stays bounded.

## Why the time-window scheme could not reach that target

Three independent causes, all measured (one tracker: about 0.3% as many coarse points as at full detail; tier ladder `TIER_SEED` level 0 = 8192 m … level
8 = 8 m):

1. **Single retained window**: each viewport refinement *replaced* `this.fine`;
   panning to a non-overlapping region deloaded the previous detail.
2. **Coarse-displacement blindness**: visibility was judged on the level-0
   skeleton, whose DP tolerance is 8192 m. At z14 the viewport half-height is
   ~5 km, so a genuinely visible stretch's coarse approximation can lie entirely
   outside the bbox and is never requested.
3. **Span collapse vs corridors**: `visibleSpanTs` collapsed all bbox
   crossings into one `[min,max]` span. A 4×4.5 km bbox over a dense city area intersects
   **434 disjoint visits** (55,498 fine points); the collapsed span
   is the whole recorded history, which the 48 h newest-anchored clamp cut to the last two
   days. No time-window scheme expresses 434 islands; the bbox does, in one key.

## Decision

**The refinement fetch unit is bbox+zoom, not a time window.** The server
answers "all points of this device inside this bbox at this tier, time-ordered",
exact geometry via the existing per-level partial GiST indexes
(`km_pruned_geom_d*`; dense-city worst case 41,711 rows in 182 ms cold at the 16 m
tier, `log2_m` 4 — measured as "level 7" under the superseded rank keying).
The client holds a bounded set of such patches over the permanent coarse
skeleton and evicts least-recently-visible patches beyond a point budget.

Eviction degrades a region back to coarse; it never removes coverage. This is
what distinguishes the patch budget from the removed `MAX_LIVE_POINTS` cap:
that cap sliced the merged array (coverage loss); this one drops refinement
while the coarse skeleton keeps covering the full time range.

## Server contract

`queryLodTrack` gains an optional bbox; both endpoints
(`/api/trip-replay/[deviceId]`, `/tripshare/[token]/track`) accept
`bbox=west,south,east,north` (lng/lat degrees, MapLibre-unwrapped; west/east
may exceed ±180 on antimeridian-spanning views).

- **Normalization is server-side**: shift lngs into canonical range; a bbox
  crossing ±180 becomes two `&&` envelopes OR-ed. Width ≥ 360° → no bbox
  filter (whole world). The client-side `wrapLng` dance in `visibleSpanTs`
  is retired with it.
- **Row cap, level step-down**: fetch at the zoom-resolved level with
  `LIMIT cap+1` (cap 60,000). Overflow → drop two tier levels (towards
  the coarsest `km_tiers` row) and retry; past the coarsest the rows are truncated. The response's `detail` reports the achieved tier. One query in the
  common case; bounded worst case. This also caps a pathological
  zoom=19-over-the-world request, which the un-capped time-window query never
  did.
- Bbox mode skips the first/last-fix inclusion (those anchor overview/playhead
  loads; a bbox crossing has no meaningful trip endpoints) and skips the
  three-leg live tail (the live edge belongs to overview/playhead/topUpTail).
- Response shape is unchanged.

## Client contract (`LodTrackLoader`)

- **Patch** = `{bbox, bracket, islands, points, lastUsed}`. `islands` are the
  disjoint time intervals derived from gaps > 10 min in the response, the
  merge replaces coarse points only *inside* islands, so track excursions that
  leave the bbox between visits keep their coarse rendering (cause 3's
  data-loss failure mode, inverted safely: retaining coarse is at worst a
  small seam, deleting it loses the excursion).
- **The playhead window is a patch too** (time-keyed, bbox-less, exempt from
  eviction while playing): one storage, one merge path. See the next section.
- **requestVisible(rect, zoom)**: bracket ≤ the coarse bracket → no-op (the
  skeleton *is* the `COARSE_ZOOM` tier). Covered by a held patch (rect ⊆ patch.bbox and
  bracket ≤ patch.bracket) → touch LRU, no-op. Else fetch at 2× the viewport
  (small pans stay covered; bounds refetch waste on continuous panning) at the
  bracket's floor zoom.
- **Coverage is judged on held patches, not claimed windows**: a failed fetch
  stores nothing and the next settle retries, the phantom-coverage
  bookkeeping of the window scheme disappears.
- **Budget**: evict least-recently-visible patches while total patch points
  exceed 200,000 (~4.5× the dense-city worst case; the coarse skeleton and playhead
  patch are exempt). A patch whose bbox and bracket are subsumed by a newer
  patch is dropped immediately.
- **Merge** = k-way merge of pre-sorted inputs (coarse minus island-interval
  union, plus each patch, plus live appends), deduped by ts, no full re-sort
  per emission.
- Zoom out does not downgrade: the wide coarser patch coexists with finer
  ones (subsumption only drops *coarser-or-equal* covered patches), so zoom
  back in is instant until eviction.

## The playhead window while playing

Viewport boxes are asked for the current view only, and each aborts the one
before it: on a slow link a following camera outruns them. The detail ahead of
the playhead therefore comes from the playhead window, which `maybeAdvance`
keeps for both pages.

- Judged by the detail **served**, never by the zoom asked: an endpoint may
  answer a coarse zoom with fine detail. A skeleton as fine as the map's tier
  means no request at all.
- Asked again when the map wants finer than the held window was served *and*
  asked with (the second keeps a stepped-down answer from looping), or when less
  than half the reach ahead is left.
- Finer than the skeleton, the window is 30 min back and max(30 min, 90 s of wall
  time × speed) ahead: ±24 h at a fine tier exceeds the window row cap and comes
  back stepped down. Otherwise ±24 h.
- 30 min back, because a replaced window leaves only the skeleton behind the car
  outside the viewport boxes: at 60x the play zoom is about 9 and half a phone
  screen some 45 km. A real drive at 32 m holds 4,106 rows in such a window
  (2,985 with 5 min back), well under the 10,000 row cap.
- Recording gaps: the clock crosses any gap over 60 s in at most 15 s of wall
  time, far faster than windows arrive. Where the next point of the merged track
  is further than half the reach ahead, the window is judged and asked at that
  point: one request per gap, for its far end. Finer points than the skeleton's
  inside a skeleton gap come from the viewport boxes, as the camera stands there.
- One request at a time; a new frame does not abort it (a jump does). After a
  failure the next one waits 5 s. The held window stays until replaced.
- A window served coarser than the skeleton adds its points and replaces none.
- At a live edge the window is renewed once the edge has moved by half the reach,
  not on every answer.

## Rejected

- **Client-side visibility inflation** (test the skeleton against the bbox
  inflated by 8192 m): conservative-correct but on a corridor the inflated
  bbox spans the whole history, degenerates to cause 3. The server's exact
  geometry test costs one indexed query and has no such failure mode.
- **Reusing the MVT path**: `mvt.ts` dedups on snapped geometry, destroys
  time-ordering; the scrubber needs the ordered polyline.
- **Precomputed static chunks**: dynamic bbox queries against the existing
  GiST indexes are exact and already fast; a chunk table adds surface for no
  measured gain.

Prior art (LOCALIS EuroVis'20, Dou et al. 2024): both confirm the
screen-space-error selection rule the `km_tiers` zoom ladder already
implements, and both assume resident data; neither addresses streaming
eviction, which is the entire problem here. Their feature-aware-importance
lesson is already embodied in the pruner's velocity/dwell-aware `d_log2`;
the client never re-simplifies.

## Window mode also keeps the points that hold the timing

A level picks its points by their distance along the line. A stop between two of
them is lost: playback blends the dial's speed from one point to the next, so it
creeps through the stop with a speed taken from the two ends.

So a window load (no bbox) also reads the window's points below the level and adds
those where an even pace would be off (`wayPoints.ts`): the way driven over time,
integrated from the reported speeds (the place of a standing car wanders), is
thinned by Douglas-Peucker with a 4 m tolerance. At the 32 m level that is 2 to 3 %
more points. Against the raw rows (stops of 5 to 180 s inside drives, 6 devices, 14
days) the dial at that level shows over 5 km/h in 86 % of the standing time without
these points; with them in 58 % where the archive was written without the edges of
stands, in 3 % where it was written with them. The tolerance doubles until the result
fits the window row cap.

A window with more than 50,000 rows below the level gets the level's points alone
(1,025 of 1,028 two-day windows of real devices hold fewer).

It happens at read time because the stored levels also feed the map tiles, and
changing them means pruning the archive anew.

Viewport patches carry no such points. Inside a patch's islands the client replaces
the skeleton, so an added point below the patch's level stays only where the
playhead window holds it too.

## What the playback icon follows

Recorded places often do not fit their time stamps, so an icon moving from place
to place by time changes speed abruptly while the dial stays smooth. On the shared
trip page and in Replay the marker and the follow camera both take their place from
`trackMotion.ts`: the icon runs along the recorded line, and its distance on it is
the integral of the reported speed plus a correction, the difference between the
line's own length and that integral. It keeps the dial's pace and arrives where the
car was; the place in between can differ a little from the one recorded for that
time.

- `SMOOTH_MS` (6 s): half width of the triangular window the correction is spread
  over. A wider window follows the dial more closely and strays further from the
  recorded place.
- `GAP_MS` (8 s): fixes further apart are joined straight in time.

Also straight in time: between two fixes that both report speed 0 (a stand, or a
tracker that sends no speed), and where the line is longer than twice the reported
way plus 30 m. No speed is made up for them.
