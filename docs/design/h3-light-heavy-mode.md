---
title: H3 Light / Heavy Mode
parent: Design
nav_order: 7
---

# H3 stats: heavy / light mode

Code: `future_position_stats/ingestor.py` + `ingestor.sql` (tables:
`ingestor_schema.sql`; rollup build: `ingestor_prerolls.sql`). The rollups are
upserted inside each ingest chunk, so a new cell is visible within one chunk and
there is no refresh job. Endpoint read paths and the table catalogue live in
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
`collapse=none` silently serves `day`; `/api/query`'s week-hour tiers fall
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

A tick is mostly looking for work and then a handful of beads, so its cost is
kept out of the size of the history:

- **No JIT on the ingestor's connections.** The statements inside the SQL
  functions are planned without their values and costed as if they read a whole
  history, so a one-bead tick compiled for 1 s to run for 10 ms. Chunks and
  remakes spend their time inside PostGIS and h3, where JIT gains nothing.
- **The cursor range is an index condition**: `(fixtime, id) >
(coalesce(lo, '-infinity'), coalesce(lo_id, 0))`. Written as `lo IS NULL OR
...`, a plan made without the value reads the device's whole history and
  filters it.
- **The chunk's temporary table stays with the connection** and is emptied at
  commit, instead of a catalogue change on every tick.
- **Geometry is worked out once**: a piece of a move in a cell (`OFFSET 0`
  keeps the planner from repeating the intersection for every place that names
  it), a segment's geodesic length (`MATERIALIZED`), and a cell's direction
  bins, which `km_h3_agg_chunk` also maps to the res-10 parent's bins
  (`parent10_bin`) for the chunk's roll-up.

```
km_pruned      per (server,device), time order · speed knots · naive UTC
    │
    │  line-hex aggregation, computed once per chunk at time_bin[168] grain:
    │  move segments clipped through every res-12 cell they cross,
    │  bearing → direction_bin (the cell's own bins, km_dir_bins) · fixtime → time_bin[168]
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
km_h3_agg_by_hour (resolution ∈ {2,4,6}, hour_of_day, cell) Σ dir
```

The coarse rollups are **unsuffixed** tables keyed by a `resolution` column,
not per-resolution `_r2/_r4/…` tables. They exist because read-time rollup of
a country-zoom viewport measured ~1–2 s, too slow for the map; res 12 and the
day view read `km_h3_agg` directly (expression indexes on
`(hour_of_day, parent)` cover res 8/10). `km_h3_build_prerolls()` is a
full rebuild of the rollups from `km_h3_agg`, used for cold
starts and by the ingestor's start-up reconcile when the rollup sums no longer equal
`km_h3_agg` (a restored dump, say); live chunks keep them current.

## Consumers

Mode-agnostic consumers read `km_h3_agg` + the rollups (fed directly in light,
derived from the fine head in heavy):

| consumer                          | reads                                                                                            |
| --------------------------------- | ------------------------------------------------------------------------------------------------ |
| map tiles `/api/h3-cells`         | low-zoom all-view: `km_h3_agg_all`; hour view up to res 6: `km_h3_agg_by_hour`; else `km_h3_agg` |
| cell inspector `/api/h3-cell-dir` | res 10: `km_h3_agg_by_dir`; res 12: `km_h3_agg`                                                  |
| route-eta · `/api/query`          | `km_h3_agg`, exact res-12 cell (+ neighbours)                                                    |
| route-stats (speed mode)          | `km_h3_agg` t-digests over the route's cells                                                     |
| speed-lookup (reachability flood) | `km_h3_agg_all` res 10/8 · `km_h3_agg_by_dir` res 10                                             |
| status freshness                  | the h3 cursors in `system_cursors` (`last_fixtime`)                                              |

Heavy-only (read `km_h3_stats`; degrade in light): the week-hour map view
(`collapse=none`) and `/api/query`'s exact week-hour tiers. The full
source-selection matrix is in [Data Flow](../dataflow.html#h3-cells-endpoint).

## Switch (`do_mode_switch`, ingestor.py)

The cursor IS the ingest progress and the agg tables are additive; the two
must always move together, which shapes both directions.

The mode the stored statistics were built with is the comment on `km_h3_stats`
(`mode heavy`): a `TRUNCATE` leaves it, a `pg_dump` carries it, and the switch
writes it in its own transaction. The setting is compared with this mark, at
start too, so a switch made while the ingestor was down is carried out and a
restart without one empties nothing. A database without the mark is judged by
its content and then marked: a row in `km_h3_stats` means heavy, else a row in
`km_h3_agg` means light, else the setting applies. An unknown value in the
setting or the mark never causes a truncate.

- **heavy → light**: `TRUNCATE km_h3_stats` only. `km_h3_agg` + rollups stay
  current (heavy always derives them), and the cursors MUST stay; clearing a
  cursor without truncating the agg would double-count. Instant; the heatmap
  never blinks.
- **light → heavy**: truncate ALL derived tables (`km_h3_stats`, `km_h3_agg`,
  `km_h3_agg_all`, `km_h3_agg_by_dir`, `km_h3_agg_by_hour`, `km_device_hour_cells`, `km_h3_jumps` and the cell-queue tables) + delete the `h3`
  cursors; the live
  loop re-ingests from `km_pruned` in heavy mode. The fine head needs full
  history and everything folds from the same cursor, so the agg cannot keep
  serving from the old position; the heatmap empties during the rebuild.

`fuposta.rebuild` (a `km_jobs` kind, claimed by the ingestor) is the same wipe
as a job: derived tables + cursors in ONE transaction (a cursor reset with
aggregates kept double-counts, a truncate with cursors kept under-counts) and
the live scheduler re-ingests chunk by chunk. TRUNCATE waits out any
in-flight chunk (ACCESS EXCLUSIVE), and chunks serialize per device via an
advisory lock, so a rebuild and the live worker can overlap safely. The
statistics are empty until the re-ingest has caught up, so nothing queues
this job by itself: a device leaving the set and a change of the
rules are merged in cell by cell instead (below).

## Remaking cells (`km_h3_remake`, the cell queue `km_h3_todo`)

The agg tables are device-blind and tdigests don't subtract, so a
contribution cannot be taken out and put back. `km_h3_remake(cells9, hod)`
makes the statistics under a set of res-9 cells again, for one hour of the
day or all of them, from all devices' segments as far as each device's
ingest has drawn them (`km_h3_agg_chunk`'s area mode: every device's beads
within 2.1 km, each with its true next bead), then the rollups above them,
each level from the next finer one. A move's time is shared by its pieces'
share of its length, so cells outside the set are left out before the
expensive cutting. Direction bins for `km_h3_agg_by_dir` are worked out only
for the res-12 cells that hold rows: few of a res-9 cell's 343 children do, and
for all of them the roll-up was about half of a remake.

Everything to remake goes through one queue, `km_h3_todo`, keyed (hour of
the day or `-1` for all, res-9 cell): a cell is remade once however many days
or crossings touched it. Three sources feed it:

- **changed hours** (below): the cells a device's changed hours touched,
  before and after the change, for those hours of the day (for all hours when
  more than `INGESTOR_CHANGED_QUEUE` changed at once);
- **a device leaving the set** (`km_h3_drop`): its cells, from its hour rows;
  its cursor goes at once, its hour rows when the queue is empty (they are
  what the queue is made from again should it be lost);
- **a change of the rules**: the rules carry a version (`RULES_VERSION` in
  `ingestor.py`), recorded as the comment on `km_h3_agg`. When it differs at
  start, every device's cursor goes to its newest bead, its hour rows are made
  again with the new rules, and every cell holding statistics or touched by a
  device is queued (`km_h3_rolling_start`, `km_h3_rolling_device`); the comment
  reads `rules N rolling` until the queue is empty. The stored rows serve and
  the ingest goes on from the new cursors with the new rules meanwhile.

`km_h3_todo_step` claims the entries of one region (a res-6 cell, about
36 km², up to `INGESTOR_TODO_BATCH`) with `FOR UPDATE SKIP LOCKED`, remakes
them and takes them off the queue in one transaction. A whole region at once:
the remake reads every bead within 2.1 km of its cells, and small scattered
batches read the same beads again and again (58 s instead of 37 s
for one worker). `INGESTOR_QUEUE_WORKERS` pool workers (default 2) work the
queue alongside the chunk workers. The queue is derived: missing at start, it
is made again from the data (`km_h3_todo_refill`).

The claim reads the queue in the order (hour of the day, `ord`): the entries
queued outside a remake come first within an hour, in cell order as always.
What a change of the rules queued carries a number too (`ord`), drawn from
that remake's seed and its res-6 region, and those follow, lowest number
first. A change of the rules counts as a rebuild, so what is left of one lies
evenly over the map rather than filling one corner, and every entry of a
region draws the same number, so a claim still takes a region whole. The
claim walks the queue in that order, trying each candidate's region guard as
its entry comes up and stopping at the first region it gets: one step holds
at most one region lock, so workers pass held regions over instead of one
step locking the whole queue.

An entry whose remake fails holds nothing up: the step rolls its batch back to
a savepoint and counts a failure on each entry (`tries`). An entry that failed
is claimed again only when no other entry is left, and alone, so one bad cell
cannot take its region with it; after its third failure it goes to
`km_h3_todo_failed` with the error. The set-up of a rules change marks each
step done in `km_h3_prep` together with the step itself, so one cut short (a
crash, a restart) goes on with the next device instead of starting over; the
start step, which moves the cursors, never runs twice in one set-up. The
instances wait for the set-up's lock in a loop that logs, not in a silent
blocking call.

### Parallel workers and instances

Several workers and several ingestor instances may run against one database:

| lock                          | taken by                                                                             | protects                                                |
| ----------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------- |
| device `h3:<server>:<device>` | a chunk (try-lock: a busy device is skipped), a changed-hours queueing               | the device's cursor and hour rows                       |
| region `h3r:<res-6 cell>`     | a chunk SHARED for every region its rows land in; a remake EXCLUSIVE for its regions | the statistics and the res-10/8/6 rollups in the region |
| coarse `h3coarse`             | a chunk SHARED for its rollup upsert; a remake EXCLUSIVE for its last step           | the res-4 and res-2 rollups, which span regions         |
| `h3rules` (session)           | the start-up check of the rules                                                      | one instance sets a rules change up; the others wait    |

Chunks run side by side; a remake waits for the chunks in its regions and
they wait for it, so a chunk's rows are either in what the remake reads
(committed before) or added on top of what it wrote (after); remakes of other
regions run alongside. Order: device, regions (sorted), coarse; a chunk
holding the coarse lock holds all its regions, so no one waits in a circle.
While a rules change is set up the comment reads `rules N preparing`: a set-up
cut short is run again by the next instance (resetting the cursors is safe as
long as nothing was ingested since). Measured: two regions, a
changed hour, a dropped device in each and a rules merge, worked off by two
workers while live chunks land in a region being remade (longest wait
0.2 s): equal to a full rebuild row for row (67 505 statistics rows, rollups,
hour rows), 18 s with two workers against 37 s with one; two ingestor
instances started together share the queue evenly.

## Changed hours (`km_device_hours_changed`, `km_h3_queue_changed`)

The cursor only walks forward, but the archive also changes behind it: the
pruner repairs a gap, a late upload lands in an old hour, beads are deleted
and replaced. Each device's hour row in `km_device_hour_cells` carries the
count and the sum of ids of the beads the ingest took in for that hour; an
hour whose beads at or behind the cursor no longer match was changed after
the statistics took it in. The ingestor checks the newest days every
10 minutes and the whole history daily (`INGESTOR_CHECK_*`), on its own
schedule: a restart checks everything again, the fingerprint is the record.

`km_h3_queue_changed` makes the device's hour rows of the changed hours
again and queues the cells they touched, before and after the change, for
those hours of the day. The hour of the bead before each changed hour is
taken too, since the segment into the hour starts there. Measured:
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
1 Hz device does not outweigh a 0.1 Hz one. Gates read `n`.

This is deliberately orthogonal to heavy/light, applied in both modes, never
per-mode, or `n`/`t` would mean different things inside the shared `km_h3_agg`.

m2 re-pooling (across hour/dir/resolution and the heavy→agg derive) uses the
**t-weighted** parallel-variance combine:
`SUM(m2) + SUM(ss²/t) − SUM(ss)²/SUM(t)`, t replaces n as the weight; a plain
sum of m2 across groups is wrong. The tdigests are Δt-weighted too: values
enter with weight t in tenths of a second, `round(t*10)` (min 1), for both the speed digest and the
0-centred signed-acceleration digest (clamped ±15 m/s²).

## Digest storage (`postgis/build/tdigest-packed.patch`)

Two plain digests are three quarters of a `km_h3_agg` row, and mostly repetition:
a pass enters with one entry of 16 bytes per tenth of a second, and three quarters
of the rows are one or two passes. That is twelve entries on average, with fewer
than three different values. PostgreSQL's own compression never looks at a tuple
below 2 kB.

The image's tdigest therefore writes runs of entries with the same mean once
(format: the comment in the patch) and restores the same entries when it reads
them, bit for bit. Every reader and the ingest use it unchanged, and a table may
hold rows of both formats: an old row is packed when something is next counted
into it. Measured on the demo's 1.09 M rows, both tables freshly written:

|                                          | plain     | packed  |
| ---------------------------------------- | --------- | ------- |
| speed + acceleration digest, bytes a row | 212 + 202 | 30 + 27 |
| heap, bytes a row                        | 558       | 199     |

Not done, with the reason:

- **An array column and SQL functions instead of the patch**: 346 bytes a row, and
  the tile query takes 3.5 times as long. SQL cannot hold merged entries that way,
  so those rows (9 %) keep the digest.
- **No digest on rows of one or two passes**: leaving it out for one pass saves
  another 9 bytes a row, but `sum_speed / t` is the stored value bit for bit on
  86 % of those rows only. The two values of a second pass cannot be worked out of
  `n`, `t` and `m2` at all.
- **`real` for the sums**: another 37 bytes a row, but 99 % of the stored means
  change (by up to 0.00002 km/h), and every later addition rounds again.
- **One row per cell and direction with the hours inside**: 2.6 hours would share a
  row, by calculation a quarter less including the indexes, for an ingest that
  rewrites all hours of a cell and an hour filter without an index.

The way into an existing database, and back: [Deployment](../deployment.html#updating).

## Hour view zoomed far out (`km_h3_agg_by_hour`)

Up to resolution 6 a tile of one hour covers so much that summing `km_h3_agg`
takes longer than a tile may (on 17.5 M rows: 12 s at res 4, 38 s to over 60 s
at res 6). From res 8 on the `(hour_of_day, parent)` indexes do it in 1.4 to
2.8 s, and a rollup there would have many times the rows, so there is none.
A table of its own rather than an hour column on `km_h3_agg_all`: that would
change its key and every reader, and carry sums nothing reads by the hour.

It is written where `km_h3_agg_all` is (ingest, remake, full build). A remake
makes res 6 from `km_h3_agg` through the res-8 index under its region lock.

An existing database is filled by the ingestor, a few res-6 regions (about
200 000 points) per transaction, chunks outside them going on; res 4 and 2 are
made from res 6 at the end. The table's comment holds the place reached and
then `ready`; the map sums `km_h3_agg` until it reads `ready`. At start a
filled table whose sum differs from `km_h3_agg_all` loses the mark and is filled
again.

Counts, dwell and mean speed of a cell equal the query-time sum. Its percentiles
can differ slightly: the table merges what is merged already (see Merging digests).

**One index instead of the two on the parent, built and not taken.** The res-12
cells under any cell share its leading digits, so they are one range of
`h3_index` (a pentagon's too), and an index on `(hour_of_day, h3_index)` answers
for res 8 and 10 alike. On 7.45 M real rows with packed digests:

|                            | two parent indexes | one on (hour, cell) |
| -------------------------- | ------------------ | ------------------- |
| both, freshly built        | 450 MB             | 187 MB              |
| table with all its indexes | 2,240 MB           | 1,977 MB            |
| tiles, median              | 22 to 647 ms       | 22 to 675 ms        |
| ingest, remake             |                    | the same within 6 % |

It saves an eighth of the disk and no time. In return the tiles need a second way
to ask for as long as a database lacks the index, JIT off (a join on ranges is
estimated at many times the table), and an older web service times out on the
hour view of the changed table. Without any index for the hour, by ranges on the
primary key alone, city tiles at res 8 took up to 4.9 s; the rollup down to res 8
and 10 would be 385 MB.

## Merging digests

A cell of a tile, a row of the rollups and a route's cell are merges of many
digests. At compression 100 tdigest keeps 35 to 55 entries of a merge, and the one
at the median holds 10 % of the time, in some cells 18 %. Where a cell has a slow
and a fast road, that entry averages both sides of the gap between them, and the
median is a speed nobody drove. Which rows it averages depends on their order, so
the answer also changes with the query plan and with parallel workers.

The patched aggregate `tdigest(digest)` therefore returns compression 500 whatever
its inputs have (`MERGE_COMPRESSION`), and collects up to 20 000 entries before it
merges any (`MERGE_STATE_COMPRESSION`). The SQL stays as it is. Up to that size the
result is the same bit for bit in any order and with any number of workers.
Quantiles are read from a digest as it stands, without the second compaction the
extension did on every call.

Error of the percentiles in km/h, mean and (worst), over the 410 cells of
resolution 8 that merge 60 rows or more at 16:00 on the demo, in ten random orders;
exact is the weighted percentile over all entries of the merged rows:

| merge           | p10         | p50         | p90        | median, spread of the orders |
| --------------- | ----------- | ----------- | ---------- | ---------------------------- |
| compression 100 | 0.25 (15.7) | 0.64 (23.8) | 0.23 (8.6) | 0.51 (14.0)                  |
| compression 500 | 0.11 (7.4)  | 0.14 (8.5)  | 0.05 (0.9) | 0                            |

What is stored merged gets 500 too, by the same aggregate:

- `km_h3_agg` does not grow (56 bytes of digests a row either way): rows of few
  passes keep single entries, which pack better than merged ones. From ten passes
  on, the stored median is off by 0.08 to 0.12 km/h on average instead of 0.25 to 0.45.
- `km_h3_agg_all` grows from 505 to 890 bytes a row, and the median of its res-8 and
  res-10 rows, which is what the map shows for all hours, is off by 0.10 to 0.14
  km/h instead of 0.38 to 0.68.
- The compression 100 of the single passes in `km_h3_agg_chunk` stays: with 500
  there the stored rows are as large and as exact.

200 and 300 cost the same time, with a mean error of the median of 0.23 and 0.17
where 500 has 0.11. 1000 gives 0.07 for larger digests (150 cells).

## Rollup set

- **Trimmed.** `km_h3_agg_all` (res 2/4/6/8/10),
  `km_h3_agg_by_dir` (res 10) and `km_h3_agg_by_hour` (res 2/4/6) are
  materialised; any other grain rolls up `km_h3_agg` at read time.
- **Coarse 168 pre-roll (heavy): not built.** The `collapse=none` path reads
  `km_h3_stats` directly, with the `n < 30` fallback re-aggregating at
  `resolution − 2`. Revisit only if the week-hour view actually gets used at
  country zoom.

Open knob: `sum_dist`, `sum_a_dt`, `sum_a2_dt`, `brake_t`, `lowest_fixtime` and
`highest_fixtime` of `km_h3_agg` have no reader in this repository. Without them a
packed row is 146 bytes instead of 199. Dropping them is a decision against the
derivations they are kept for (`ingestor_schema.sql`): only a full rebuild from
`km_pruned` brings them back.

Open knob: `km_h3_agg_by_dir` materialises resolution 10 only; other
resolutions are a schema-compatible insert away if a consumer needs
directional reads at another grain.
