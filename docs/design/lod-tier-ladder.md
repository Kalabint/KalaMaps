# LOD tier ladder: threshold-keyed, one tier per zoom

Owner of: `km_tiers`, `km_pruned.d_log2`/`t_log2`, the partial GiST indexes
(`pruner/schema.sql`), and the zoom→tier pick. The ladder is seeded by both
`pruner/pruner.py` and `kalamapsDb.ts` (`TIER_SEED`): change both.

## Why a tier per zoom

Where one 1024 m tier served z5 to z8, a warm viewport of 12 tiles over 714.5 M synthetic rows
(worldwide OSM geometry in `km_pruned`) took 61 s at z7 and 121 s at z6, against 1.1 to 1.5 s at
z8 to z10. From the coarsest tier of that ladder the two took 1.2 s and 2.3 s: the scan is the
cost, not the geometry.

## The ladder

From z4 to z12 a tier is about 3.4 screen px at its `min_zoom` (512 px tiles, at the equator);
beyond that one tier serves several zooms. Key is `log2(distance_m)`, so **coarse is the high
number**. This is the seed; the pruner's settings page edits it.

| log2_m | distance_m | time_min | min_zoom |
| ------ | ---------- | -------- | -------- |
| 15     | 32768      | 8192     | 0        |
| 14     | 16384      | 4096     | 4        |
| 13     | 8192       | 2048     | 5        |
| 12     | 4096       | 1024     | 6        |
| 11     | 2048       | 512      | 7        |
| 10     | 1024       | 512      | 8        |
| 9      | 512        | 256      | 9        |
| 8      | 256        | 128      | 10       |
| 7      | 128        | 64       | 11       |
| 6      | 64         | 64       | 12       |
| 5      | 32         | 64       | 14       |
| 4      | 16         | 64       | 18       |
| 3      | 8          | 64       | 19       |

Stored as the exponent, not the metres: `smallint` does not hold 32768.

The threshold is the key, not a rank: a rank would renumber every finer tier on an insertion and
break the `d_log2 >= N` predicates of the partial indexes. The tiers nest as
`{d_log2 >= L} ⊆ {d_log2 >= L-1}`, and a step coarser (`queryLodTrack`'s step-down) counts _up_.

## Which point a tile shows

Every dot of a zoom is a dot of all finer zooms: zooming in only adds, zooming out only takes
away. A tile keeps one point per device and grid cell (`queries/mvt.ts`), and three things hold
that:

- The point of the coarsest tier wins, among those the newest. A finer zoom has candidates the
  coarser one lacks, and the newest of all would often be one of them, beside the dot it replaces.
- Cells are `floor(x / tolerance)`: each lies whole within one of the next coarser zoom. Cells
  centred on the grid (`round`) straddle two.
- Tolerances are a power of two apart, so the tolerance has no floor of its own: a floor would
  break the ratio at the finest tiers. Zooms that share a tier show the same points.

A dot is therefore not the last pass through its cell.

## Changing the ladder

`assign_levels` runs the dither chain finest→coarsest, each tier decimating the previous survivor
set, so a tier inserted above the finest leaves every finer set bit-identical: only the insertion
point and above change. **The cheapness is one-directional.** A tier _finer_ than the current
finest needs no rename, the key just continues down (2 = 4 m, 0 = 1 m, the lowest the API takes),
but every coarser step gets a different input: on a 4,000-fix synthetic run at 5 m spacing, adding
a 4 m tier moved 2,918 of 4,000 points and shifted every cumulative set from tier 11 down; only
12 to 15 held. Reported `accuracy` in `km_pruned` is median 5.0 m, p90 19.0 m (2 % sample), so
tiers below 8 m separate points mostly by fix noise.

After an edit:

- The webservice reads `km_tiers` once per process: restart it.
- Rows get their tags from `pruner.backfill`, which redoes only what the raw positions still
  cover. Older rows of the archive keep the tags they have.
- Until a row is redone, a new tier draws what the coarser tiers hold of it; a new coarsest tier
  holds nothing, and the tiles at its zooms stay empty.
- No index comes with a tier. `pruner/schema.sql` lists them; a tier without its own is served by
  the next finer one.
- `min_zoom` rises as the distance falls, or the edit is refused: `getLayerConfig` takes the next
  tier's `min_zoom` as each bracket's ceiling.

## `t_log2` carries the _distance_ key

The time ladder repeats 64 min across five tiers, so `log2(time_min)` is not
unique and cannot identify one. `t_log2` therefore holds the tier's `log2_m`,
which tier's cadence a dwell bead satisfies, not a time value.
