---
title: Pipeline Lifecycle
parent: Design
nav_order: 4
---

# Pipeline lifecycle: bootstrap, hierarchy, and the rolling buffer

> **Status:** BUILT. Order is loader → pruner → {h3, segmentation side branch}; h3 consumes km_pruned. The segmentation sections below are archived design for the unwired side branch.

Resolves the open coordination questions of the retired `pipeline-coordination.md`
(its surviving decisions live in the
[Loader & Control Plane](loader-control-plane.html) decision appendix) into one
end-to-end model. The driving constraint is **reduced error
surface**: a per-device, single-direction pipeline with one unit of work
replaces the demand-driven partial-coverage model (three-edge cursors, watermark
reconciliation).

---

## Processing hierarchy

```
loader  ──▶  pruner  ──▶  h3 (fuposta)
                     └──▶  segmentation (side branch)
```

Strict dependency order: **loader first** (raw GPS must exist), **pruner second**
(consumes km_positions → km_pruned), **h3 and segmentation third** (both consume
km_pruned, h3 for the aggregates, segmentation for trips/stays; neither can start
until the pruner has produced output for the range). This ordering is the
coordination contract; a downstream stage never runs ahead of its input.

---

## Two phases

The system has a **bootstrap** phase (batch ETL over all history) and a
**steady-state** phase (streaming with a rolling buffer). The transition is
per-device and demand-steered.

### Phase 1: bootstrap (batch)

**Bootstrap depth = the coverage range.** Supersedes the old "default
one year" rule: depth is the device's coverage `[coverage start, now]`, loaded as a
single forward sweep (`loader-control-plane.md`), now-all → coverage start =
earliest fixtime (full history), now-window → coverage start =
`now − loader.coverage_window_days` (default 180). now-window is the
footprint-bounded common case; now-all is the explicit
"build the deep archive". now-window devices hold the same footprint in Phase 1 and
Phase 2.

1. **Loader** loads the device's coverage range `[coverage start, now]` from Traccar
   into `km_positions`, despike-enabled at ingest, via a single forward sweep
   (`loader-control-plane.md`).
2. **Pruner** processes the loaded range into `km_pruned`; **h3** then ingests
   `km_pruned` into the aggregates (`km_h3_agg` + rollups; `km_h3_stats` in heavy).
3. **Segmentation waits** until the pruner has consumed the device; it does not run
   on a partial archive (hierarchy above). Once km_pruned is complete, it
   segments it.

Backlog is **demand-steered**: new devices arrive disabled, and a device's
bootstrap starts when an admin sets its coverage (process the backlog that
matters, not every device eagerly).

Full-history bootstrap is the path that produces an archive older than the
buffer: those rows are pruned into `km_pruned` (which is never trimmed) and
then the raw rows beyond the retention cap (`loader.retention_days`, default
365, opt-in via `loader.retention_enabled`) age out, exactly as in Phase 2.
Requesting full history is therefore "build the deep archive once"; the
default skips it.

### Phase 2: transition to rolling buffer

Once a device's bootstrap range is loaded and pruner+h3 have caught up, the
loader **reaps `km_positions` rows below the device's coverage window start**
(now-window: `now − window`, via `trim_windows`; now-all: only the opt-in
`retention()` cap applies) and switches to streaming the live tail. The reap is
**archive-gated**; `reap_below` deletes only below the newest bead a completed archive
check confirmed (`verified_to`), and only rows that were in the cache when that check
started (`verified_since`), so a clean row in a not-yet-pruned hole is never lost. From here
`km_positions` is a rolling buffer bounded by the coverage window; a now-all
device keeps full raw history unless retention is enabled. (The earlier
"1-year rolling buffer" wording predates the coverage-window model; the knobs
are `loader.coverage_window_days`, default 180, for window devices, and
`loader.retention_days` + `loader.retention_enabled` for the now-all cap.)

The archive survives the buffer roll: `km_pruned` is never trimmed, `km_h3_stats`
is regenerable, segmentation output persists. Only the raw buffer rolls.

---

## Segmentation reads km_pruned, all levels, no LOD limit (archived design, unwired side branch)

> Archived: segmentation is an unwired side branch. Kept because
> the all-levels-safety rationale binds any future consumer of `km_pruned`.

**Decision: segmentation's input is `km_pruned`, reading ALL rows for the device
regardless of `d_log2`/`t_log2`.** It does not use the map's zoom selector
(`d_log2 >= L`); it reads the entire retained point set for the
device, every row the pruner kept.

Rationale and why this is safe:
- **It is the status quo principle, not a new risk.** The earlier prototype already
  segmented off `kalaMaps_8m_64min`: the finest
  legacy pruned LOD, the exact cadence km_pruned's finest tier reproduces.
  It never read raw `tc_positions`. Current output quality is accepted,
  so km_pruned-all-levels is equivalent-or-better.
- **The pruner keeps detail where it matters.** The two-state machine preserves
  dwell beads (STOPPED keepalive) and movement vertices (distance-decimated);
  it drops only redundancy. Segmentation is designed to work with that density.
- **1:1 verbatim copy carries the columns segmentation needs.** km_pruned preserves
  `accuracy` and `attributes` (motion/activity/charge) verbatim, so trackintel
  segmentation and the attribute passes have their inputs. This is *why* the
  copy is verbatim, not a transform. (km_positions must therefore also carry
  these columns; the column set is frozen to the consumers' union in
  `loader/schema.sql`; see `loader-control-plane.md`.)

**Acceptance gate: legacy-only, currently unrunnable.** The gate was: diff
staypoint and tripleg counts for one device on km_pruned vs the legacy
`kalaMaps_8m_64min` pyramid. That table no longer exists in this repo or its
database, so the diff could only run against an export of the earlier
database; re-scope the gate when the
segmentation side branch lands. The despike pre-pass removes jitter that may have
bridged dwell gaps, so the two were never guaranteed identical; the diff
confirms adequacy, not identity.

---

## Reprocessing after the buffer rolls: discouraged by design

Once Phase 2 begins, raw GPS older than the coverage window (or the
`loader.retention_days` cap for now-all devices) exists only in Traccar.
Re-running pruner/h3/segmentation with **changed parameters** (new tiers, new
despike constants, new segmentation thresholds) over the full history requires
re-fetching that history from Traccar, the expensive paged path.

This is intentional friction. The UI must make it **clear that changing stats
parameters after bootstrap is not a cheap operation**: it invalidates the
archive's era and forces a full refetch+reprocess, not an incremental rerun.
Traccar retaining full history makes
it *possible*, not *cheap*. Pin the parameters before bootstrap; treat changes
as a deliberate, announced rebuild.

---

## What this retires from the demand-driven model

The "all or nothing per device" unit of work removes, by design:

- the three-edge coverage invariant (raw-present / despike-resolved /
  classified): collapses to a per-device "is this device bootstrapped" flag
  plus the rolling-buffer window;
- partial-range demand coordination between consumers, the hierarchy
  (loader → pruner/h3 → segmentation) sequences them instead;
- per-consumer watermark reconciliation for the drop decision; the loader reaps
  raw by coverage window / age, **archive-gated** (only what a completed archive
  check confirmed; `loader.py:reap_below`), not by `min(consumer cursors)`.
  **`km_pruned` is never auto-dropped**, only an explicit `pruner.rebuild` deletes
  the archive.

The cursor mechanics that remain valid: the single forward sweep
(`km_loader_state.backfill_at`) for Phase 1, per-consumer leading cursors for
incremental catch-up, and the despike `is_spike`/`despiked_id` edge. See
`loader-control-plane.md` for the built shape.
