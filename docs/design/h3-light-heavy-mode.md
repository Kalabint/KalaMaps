---
title: H3 Light / Heavy Mode
parent: Design
nav_order: 7
---

# H3 stats: heavy / light mode

Status: **BUILT**, in `future_position_stats/ingestor.py` +
`ingestor.sql` (tables: `ingestor_schema.sql`; cold-start rollup build:
`ingestor_prerolls.sql`). This replaced the previous model of 7 materialised
views refreshed every 12 h; the rollups are now upserted incrementally inside
each ingest chunk, so a new cell is visible within one chunk and there is no
refresh CPU. Endpoint read paths and the table catalogue live in
[Data Flow](../dataflow.html); this doc owns the mode semantics, the switch
algorithm, and the n/t weighting model.

## Modes

`fuposta.h3_mode ∈ {heavy, light}`, a **live** `km_settings` key (default
`light`), re-read by the ingestor on its devscan cadence (30 s, no restart)
and switchable from the settings UI; a change triggers `do_mode_switch`.

The trade: heavy buys per-device drill-down and the exact 168-bin week-hour
view for the price of the fine head `km_h3_stats` (per server / device /
time_bin[168] / direction rows). Light skips the fine head entirely (smaller
and cheaper) and week-hour consumers degrade to hour-of-day (`/api/h3-cells`
`collapse=none` silently serves `day`; predict-path's week-hour tiers fall
back in `stats.py`). The consumer-facing tables are identical in both modes;
only the injection point moves.

## Write path

Everything below the ingestor is upserted in one transaction per chunk
(`km_h3_ingest_chunk(server, device, chunk, mode)`, default 50 000 rows), no
cron, no matviews. Source is `km_pruned` (post-despike); the cursor is the last
bead's `(fixtime, id)` in `system_cursors` (worker `h3`, `last_fixtime` and
`last_pos_id`), per (server, device), walked forward in time: an id order is not
time order (late uploads, history loaded again), and a segment joins two beads
consecutive in time. The same transaction adds the chunk to the device's hour
rows in `km_device_hour_cells` (Pulse's res-9 cells, and a fingerprint of the
beads taken in: count and sum of ids per hour), so both are made from one read
under one cursor.

```
km_pruned      per (server,device), id order · speed knots · naive UTC
    │
    │  line-hex aggregation, computed once per chunk at time_bin[168] grain:
    │  move segments clipped through every res-12 cell they cross,
    │  course → direction_bin[12] · fixtime → time_bin[168]
    │
    ├── heavy only ──► km_h3_stats   (server, device, h3@res12, time_bin[168], dir)
    │                     fine head: same chunk output, per-device grain
    ▼
km_h3_agg      [ALWAYS]   (h3@res12, hour_of_day[24], dir)   device/server-blind
    │              exact regroup time_bin → hour_of_day (additive sums, pooled m2,
    │              tdigest union); light injects here directly
    │
    │  collapsed to coarse parents in the same transaction:
    ▼
km_h3_agg_all     (resolution ∈ {2,4,6,8,10}, cell)         Σ hour+dir
km_h3_agg_by_dir  (resolution = 10, direction_bin, cell)    Σ hour
```

The coarse rollups are **unsuffixed** tables keyed by a `resolution` column,
not per-resolution `_r2/_r4/…` tables. They exist because read-time rollup of
a country-zoom viewport measured ~1–2 s, too slow for the map; res 12 and the
day view read `km_h3_agg` directly (expression indexes on
`(hour_of_day, parent)` cover res 8/10). `km_h3_build_prerolls()` is a
one-shot full rebuild of the rollups from `km_h3_agg`, used only for cold
starts and post-rebuild refresh; live chunks keep them current.

## Consumers

Mode-agnostic consumers read `km_h3_agg` + the rollups (fed directly in light,
derived from the fine head in heavy):

| consumer | reads |
|---|---|
| map tiles `/api/h3-cells` | low-zoom all-view: `km_h3_agg_all`; dir: `km_h3_agg_by_dir`; day / res-12: `km_h3_agg` |
| route-eta · `/api/query` | `km_h3_agg`, exact res-12 cell (+ neighbours) |
| route-stats (speed mode) | `km_h3_agg` t-digests over the route's cells |
| speed-lookup (reachability flood) | `km_h3_agg_all` res 10/8 · `km_h3_agg_by_dir` res 10 |
| status freshness | the h3 cursors in `system_cursors` (`last_fixtime`) |

Heavy-only (read `km_h3_stats`; degrade in light): the week-hour map view
(`collapse=none`) and predict-path's exact week-hour tiers. The full
source-selection matrix is in [Data Flow](../dataflow.md#h3-cells-endpoint).

## Switch (`do_mode_switch`, ingestor.py)

The cursor IS the ingest progress and the agg tables are additive; the two
must always move together, which shapes both directions:

- **heavy → light**: `TRUNCATE km_h3_stats` only. `km_h3_agg` + rollups stay
  current (heavy always derives them), and the cursors MUST stay; clearing a
  cursor without truncating the agg would double-count. Instant; the heatmap
  never blinks.
- **light → heavy**: truncate ALL derived tables (`km_h3_stats`, `km_h3_agg`,
  `km_h3_agg_all`, `km_h3_agg_by_dir`, `km_device_hour_cells`) + delete the `h3`
  cursors; the live
  loop re-ingests from `km_pruned` in heavy mode. The fine head needs full
  history and everything folds from the same cursor, so the agg cannot keep
  serving from the old position; the heatmap empties during the rebuild.

`fuposta.rebuild` (a `km_jobs` kind, claimed by the ingestor) is the same wipe
as a job: derived tables + cursors in ONE transaction (a cursor reset with
aggregates kept double-counts, a truncate with cursors kept under-counts) and
the live scheduler re-ingests chunk by chunk. TRUNCATE waits out any
in-flight chunk (ACCESS EXCLUSIVE), and chunks serialize per device via an
advisory lock, so a rebuild and the live worker can overlap safely. This job
is also the only correct way to remove a device's contribution: the agg tables
are device-blind and tdigests don't subtract.

The rules the rows are made with (segment classes, what each books, the
bearing) carry a version (`RULES_VERSION` in `ingestor.py`); every rebuild
records it as the comment on `km_h3_agg`. At start the ingestor compares the
two and queues the rebuild itself when they differ, before the first chunk.

## Changed hours (`km_device_hours_changed`, `km_h3_recompute`)

The cursor only walks forward, but the archive also changes behind it: the
pruner repairs a gap, a late upload lands in an old hour, beads are deleted
and replaced. Each device's hour row in `km_device_hour_cells` carries the
count and the sum of ids of the beads the ingest took in for that hour; an
hour whose beads at or behind the cursor no longer match was changed after
the statistics took it in. The ingestor checks the newest days every
10 minutes and the whole history daily (`INGESTOR_CHECK_*`), on its own
schedule: a restart checks everything again, the fingerprint is the record.

A changed hour cannot be taken out of the statistics and put back (they are
device-blind, digests do not subtract). `km_h3_recompute` instead makes every
cell the hour touched, before and after the change, again from all devices'
segments in that hour of the day, as far as each device's ingest has drawn
them, then the rollups under them, each level from the next finer one. The
hour of the bead before each changed hour is taken too, since the segment
into the hour starts there. Every device's ingest waits meanwhile (their
advisory locks). Recomputes run within a time budget per maintenance pass
(`INGESTOR_RECOMPUTE_BUDGET_S`); more changed hours at once than
`INGESTOR_CHANGED_REBUILD` queue a full rebuild instead. Measured on a test instance:
after pruner repairs on three trackers sharing one road, the result
equals a full rebuild row for row (statistics, rollups, hour rows).

## Weighting: n (count) + t (dwell), pipeline-wide

Both modes store two weights per group:

- **`n`** = contribution count, the sufficiency gate: one per move segment per
  res-12 cell it crosses, plus one per dwell segment in its start cell
  (`count(*)` over `contrib` in `km_h3_agg_chunk`). It is **not** a fix count:
  a move segment crossing four cells adds 4, and a `km_pruned` row counts once
  however many source fixes it stands for (`skipped_points` is not read). Every
  consumer threshold is count-based (route-eta's `N_FLOOR`, speed-lookup's
  observation floors, the map's `n < 30` density fallback).
- **`t`** = Σ Δt dwell seconds (FLOAT8). Δt is the forward per-fix gap,
  classified per segment (`km_h3_segments`, one definition): **move** (Δt ≤ 30 s,
  implied speed 5–250 km/h) is clipped through every res-12 cell it crosses,
  sharing Δt proportional to in-cell length, at the speed interpolated to the
  middle of its piece; **dwell** (below 5 km/h) caps Δt at 300 s in the start
  cell at its own speed (chord/Δt); **gap** (the rest: the tracker sent nothing
  usable, the path is unknown) books nothing. The direction is the true bearing
  on the sphere, the one the readers bin with.

`sum_speed / m2 / sum_cos / sum_sin` are **Δt-weighted** (Σ speed·Δt, …), so
**mean speed = `sum_speed / t`**, time-averaged and fix-rate-independent: a
1 Hz device no longer outweighs a 0.1 Hz one. Gates still read `n`; the only
consumer-visible change was the mean's denominator moving `n → t`.

This is deliberately orthogonal to heavy/light, applied in both modes, never
per-mode, or `n`/`t` would mean different things inside the shared `km_h3_agg`.

m2 re-pooling (across hour/dir/resolution and the heavy→agg derive) uses the
**t-weighted** parallel-variance combine:
`SUM(m2) + SUM(ss²/t) − SUM(ss)²/SUM(t)`, t replaces n as the weight; a plain
sum of m2 across groups is wrong. The tdigests are Δt-weighted too: values
enter with weight t in tenths of a second, `round(t*10)` (min 1), for both the speed digest and the
0-centred signed-acceleration digest (clamped ±15 m/s²).

## Resolved build details

Both items the original design left open are settled:

- **Rollup set, trimmed.** Only `km_h3_agg_all` (res 2/4/6/8/10) and
  `km_h3_agg_by_dir` (res 10) are materialised. No coarse day- or extra
  dir-rollups exist: the day view reads `km_h3_agg` at query time (the
  `(hour_of_day, parent)` expression indexes cover the fast zooms), and any
  non-pre-rolled grain rolls up `km_h3_agg` at read time.
- **Coarse 168 pre-roll (heavy): not built.** The `collapse=none` path reads
  `km_h3_stats` directly, with the `n < 30` fallback re-aggregating at
  `resolution − 2`. Revisit only if the week-hour view actually gets used at
  country zoom.

Open knob: `km_h3_agg_by_dir` materialises resolution 10 only; other
resolutions are a schema-compatible insert away if a consumer needs
directional reads at another grain.
