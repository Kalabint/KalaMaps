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

## Demo data arrives archived

The demo data of an empty KalaMaps ([endpoint](../dataflow.md#demo-data)) is a ready
`km_pruned` in `demo/archive.xz`, made by the pruner itself (`demo/make_archive.py`):
parsing, despiking and pruning at the press would leave an empty map for minutes. It has
no statistics, which are too large for the repository and are built from the archive, and
of the raw positions only each device's newest fix, which the live marker and the device
list's battery, voltage and ignition are read from. A pruner band starting on that row
would prune one row, keep nothing and delete its bead, so the device's pruner state keeps
the commit ceiling short of it until newer rows arrive, and calls the despiked front seen
past that row: else the first newer rows would have the pruner redo the 300 s before it
from raw rows that are not there, and drop their beads. What reads a stretch of raw rows
gets that one alone: the live trail and the arrival prediction of a share.

The file holds times on the local clock since a Monday, so any week can be its last.
The loader commits the people's newest week first, so tracks show at once, then the rounds of
the taxis' loop, then the people's older weeks, newest first and a commit for each. After the last it
switches the speed statistics on, which walk forward only.

The people are parked most of the time and, loaded this way, never move again. Two taxis
are what moves whenever somebody looks. A simulated taxi waits for most of its day, so what
both drive is a loop: one day with every wait cut short (`demo/make_loop.py`), with the
engine running to 20 s, with the ignition off to 75 s, above the 60 s at which a drive
ends. The loop knows no calendar: its length is a constant and a taxi is at the time since
the epoch modulo it, the second one later by a shift searched for the least time in which
both stand. The file holds the loop once, the middle one of three rounds pruned in a row,
so that a round is joined to the next as the pruner joins them; the loader lays it round
after round over one ring, six rounds. From then on the web service sends what has
become due through the phones' ingest, every few seconds and a day back at most, so that
the fixes are stored, despiked, pruned and shown like any phone's. The id of a fix is its
millisecond, in the history as in what is sent: a restart or a second web service stores
nothing twice. Nothing is added either: a simulated device's rows go round in a ring (six
rounds for a taxi, 26 weeks for a person of the demo stack), the row one ring old moving in
time to be the fix that is due, in `km_positions` and `km_pruned` (`lib/server/demoRing.ts`,
whose `demoRing` alone says whose rows may move). The identifiers are public, so whoever reaches `/api/osmand` can add fixes
to the taxis.

A demo device has an identifier `demo:<key>`, the people with source `import`, the taxis
`osmand`; deleting one leaves no marker.

## Whoever consumes km_pruned

A consumer may read **all** of a device's rows, whatever their `d_log2`/`t_log2`:
the pruner keeps dwell beads and movement vertices and drops only redundancy, and
copies `accuracy` and `attributes` verbatim.
