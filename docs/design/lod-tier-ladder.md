# LOD tier ladder: threshold-keyed, one tier per zoom

Owner of: `km_tiers`, `km_pruned.d_log2`/`t_log2`, the per-tier partial GiST
indexes, and the zoom→tier pick. Supersedes the 9-tier pyramid, which was seeded
in three places (`pruner/schema.sql`, `pruner/pruner.py`, `kalamapsDb.ts`).

## Two defects, measured

**1. Levels 0 and 1 each spanned a run of zooms; levels 2–5 spanned one.**
Level 1 (1024 m) served z5–z8, so across z8→z6 the bbox grew 16× while the
threshold stayed put. Warm, 12-tile viewport over Zurich, 714.5 M-row synthetic
corpus (worldwide OSM geometry loaded into `km_pruned`)
(`bench_viewport`, each combination run twice, first discarded):

| z | tier | viewport ms | worst tile ms | features |
|---|---|---|---|---|
| 10 | 3 (256 m) | 1,215 | 118 | 62,347 |
| 9 | 2 (512 m) | 1,547 | 203 | 85,194 |
| 8 | 1 (1024 m) | 1,102 | 169 | 106,941 |
| 7 | 1 (1024 m) | **61,032** | 15,649 | 331,445 |
| 6 | 1 (1024 m) | **121,200** | 25,777 | 823,194 |

Serving those two zooms from level 0 instead measures 1,198 ms (z7) and
2,313 ms (z6); the scan is the cost, not the geometry. At z6 the 1024 m tier is
0.84 screen px, and the worst tile sits 4 s under the 30 s `statement_timeout`.

**2. `d_level` named a rank.** Inserting a tier renumbered every finer one,
invalidating all nine `WHERE d_level <= N` partial-index predicates, a full
rebuild, though `assign_levels` only recomputes the coarse end.

## The ladder

Sized at ≈3.4 screen px at `min_zoom` on 512 px tiles, the rule levels 2–5
already followed. Key is `log2(distance_m)`, so **coarse is the high number**.

| log2_m | distance_m | time_min | min_zoom | |
|---|---|---|---|---|
| 15 | 32768 | 8192 | 0 | new |
| 14 | 16384 | 4096 | 4 | new |
| 13 | 8192 | 2048 | 5 | was lod 0 |
| 12 | 4096 | 1024 | 6 | new |
| 11 | 2048 | 512 | 7 | new |
| 10 | 1024 | 512 | 8 | was lod 1 |
| 9 | 512 | 256 | 9 | was lod 2 |
| 8 | 256 | 128 | 10 | was lod 3 |
| 7 | 128 | 64 | 11 | was lod 4 |
| 6 | 64 | 64 | 12 | was lod 5 |
| 5 | 32 | 64 | 14 | was lod 6 |
| 4 | 16 | 64 | 18 | was lod 7 |
| 3 | 8 | 64 | 19 | was lod 8 |

Stored as the exponent, not the metres: `smallint` does not hold 32768.

The subset property inverts with the key (`{d_log2 >= L} ⊆ {d_log2 >= L-1}`)
so the MVT predicate, the partial-index predicates, the `queryLodTrack`
step-down (now counting *up*) and `_smoketest.py`'s assertion all flip together.

## What insertion costs

`assign_levels` runs the dither chain finest→coarsest, each tier decimating the
previous survivor set, so inserting above 1024 m leaves every set at 1024 m and
finer bit-identical. Only the insertion point and above are recomputed
in `km_pruned`.

| | rank-keyed | threshold-keyed |
|---|---|---|
| indexes finer than the insertion | rebuilt (numbers shifted) | untouched |
| index at the insertion point | rebuilt | rebuilt (its set changes) |
| new tiers | created | created |

Removal is symmetric: drop that tier's index, remap its rows to the next finer
value, rebuild only the coarser ones.

**The cheapness is one-directional.** Extending *finer* than the current finest
needs no rename; the key just continues down (2 = 4 m, 1 = 2 m, and `smallint`
reaches −32768 for sub-metre), but it is a full reprune. The chain starts every
point at the finest tier and decimates upward, so a new bottom step feeds every
coarser step a different input. Measured on a 4,000-fix synthetic run at 5 m
spacing, adding a 4 m tier moved **2,918 of 4,000 points** and shifted every
cumulative set from tier 11 down; only 12–15 held.

Reported `accuracy` in `km_pruned` is median 5.0 m, p90 19.0 m (2 % sample), so tiers below 8 m separate points mostly by fix noise.

## `t_log2` carries the *distance* key

The time ladder repeats 64 min across five tiers, so `log2(time_min)` is not
unique and cannot identify one. `t_log2` therefore holds the tier's `log2_m`,
which tier's cadence a dwell bead satisfies, not a time value.

## Migration

The last section of `pruner/migrations.sql` (run by hand, kept as a comment)
renames, remaps and rebuilds the indexes. It does **not** insert the four coarse tiers and does not reprune;
`pruner/reprune_coarse_tiers.py` does both, in one pass, and has been run
(c171d56). `km_tiers` now carries the full 13-tier ladder above and
every tier holds rows.

**A `km_tiers` row is a promise that the tier holds rows.** Two readers break on
an empty one, in opposite directions:

- `resolvePrunedTier` picks the finest tier whose `min_zoom <= z`. An empty tier
  owning a zoom returns nothing but the window's first and last fix.
- `getLayerConfig` pairs each tier's `min_zoom` with the *next* tier's as its
  bracket ceiling, so it requires `min_zoom` to ascend. Parking an empty tier at
  a high `min_zoom` to dodge the first problem scrambles the bracket table;
  `zoomBracket` then returns 0 for every zoom and `LodTrackLoader.requestVisible`
  early-returns, **silently disabling viewport refinement**: the track stays at
  its coarse skeleton and no error is raised anywhere.

So the tiers are inserted **with** the reprune that fills them, never before.
