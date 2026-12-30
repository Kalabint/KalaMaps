---
title: Pipeline Lifecycle
parent: Design
nav_order: 4
---

# Pipeline lifecycle: bootstrap, hierarchy, and the rolling buffer

A per-device, single-direction pipeline with one unit of work, chosen to keep
the **error surface** small: no demand-driven partial coverage, no watermark
reconciliation between consumers.

## Processing hierarchy

```
loader  ──▶  pruner  ──▶  h3 (fuposta)
```

**Loader first** (raw GPS must exist), **pruner second** (`km_positions` →
`km_pruned`), **h3 third** (aggregates from `km_pruned`). A downstream stage never
runs ahead of its input.

## Bootstrap (batch)

**Bootstrap depth is the coverage range**, `[coverage start, now]`, loaded as a
single forward sweep and despiked at ingest. "Last N days": coverage start = `now − loader.coverage_window_days` (default 180),
footprint bounded. "Everything": the earliest fix in Traccar, the explicit "build the
deep archive".

Backlog is **demand-steered**: new Traccar devices arrive disabled, and a device's
bootstrap starts when an admin sets its coverage.

## Rolling buffer (steady state)

The loader streams the live tail and reaps `km_positions` below the coverage
window (`trim_windows`; now-all devices only under the opt-in `retention()` cap,
`loader.retention_enabled` + `loader.retention_days`, default 365). The reap is
**archive-gated** ([Retention](loader-control-plane.html#retention-archive-gated-safe-by-construction)),
so a clean row not yet pruned is never lost. Only the raw buffer rolls:
`km_pruned` is never trimmed or auto-dropped.

## Reprocessing after the buffer rolls: discouraged by design

Raw positions older than the buffer exist only in Traccar, if at all.
`pruner.backfill` prunes again only what `km_positions` holds: beads whose input rows
are gone stay as they are, with the old tiers, unless the positions are fetched from
Traccar again first, the expensive paged path. A device's history goes on purpose only
with the device's deletion. Changed despike settings apply to rows not yet judged; the job `loader.recheck` checks
the stored ones again. The statistics are different: they rebuild from `km_pruned`
(`fuposta.rebuild`).

So pin the parameters (tiers, despike) before bootstrap, and treat a change as a
deliberate, announced backfill.

## Whoever consumes km_pruned

A consumer may read **all** of a device's rows, whatever their `d_log2`/`t_log2`:
the pruner keeps dwell beads and movement vertices and drops only redundancy, and
copies `accuracy` and `attributes` verbatim.
