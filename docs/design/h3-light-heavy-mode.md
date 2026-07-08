# H3 stats: heavy / light mode

Status: **BUILT** (supersedes the matview-refresh model). Live in
`future_position_stats/ingestor.py` + `ingestor.sql`: chunked line-hex engine
sourced from `km_pruned`, `fuposta.h3_mode` (light default) read live, mode
flip via `do_mode_switch`, and `fuposta.rebuild` as a claimed km_jobs kind.
The design below is the as-built model; the "Open (build details)" section at
the end is what remains. NOTE two shape corrections vs the original design:
h3 sources **km_pruned**, not km_positions (post-despike, id-cursor); and the
coarse rollups are UNSUFFIXED tables keyed by a `resolution` column
(`km_h3_agg_all(resolution, cell, …)`, `km_h3_agg_by_dir(resolution,
direction_bin, cell, …)`), not per-resolution `_r2/_r4/…` tables.

## Why

The h3 read layer today is a per-device fine base (`km_h3_stats`) + 7 materialised views
refreshed every 12h. The pre-rolled views are **necessary** — read-time rollup of a
country-zoom viewport measures ~1–2 s (benchmarked), too slow for the map. The problem
isn't the views, it's that they're **refresh-based**: laggy (a new cell waits up to 12h)
and CPU-heavy (each refresh full-rebuilds everything).

Fix: keep the rollup views, but **make them live** — the ingestor UPSERTs them incrementally
per tick instead of a periodic full refresh. Same read speed, new cells in one tick, no
refresh CPU. Plus a **heavy/light switch** that trades per-device + time-of-week detail for
a smaller, cheaper pipeline. **Default is light.**

## Data-flow hierarchy

Everything below the ingestor is live-UPSERTed per tick — no refresh.

### Write path (what the ingestor maintains)

```
km_positions          raw despiked · per (server,device) · knots · naive UTC · source of truth
    │
    │  ingestor, per (server,device) chunk:
    │  motion+speed filter → H3 res12 · course→dir bin[12] · fixtime→time_bin[168]
    │
    │     h3_mode = heavy ──► inject FINE          h3_mode = light ──► inject AGG (skips fine)
    ▼                                                       │
km_h3_stats   [HEAVY ONLY]                                  │
    │  (server, device, h3@res12, time_bin[168], dir)       │
    │  cols: n(count), t(dwell s), ss, m2, cos, sin, td, highest_fixtime  (ss/m2/cos/sin Δt-weighted) │
    │                                                        │
    │  ── derive per tick: − device, time_bin→hour ──────────┤   (runs in heavy;
    ▼                                                        ▼    "nothing to do" in light)
km_h3_agg     [ALWAYS]   ◄──────────────── light injects here directly
    │  (h3@res12, hour_of_day[24], dir)  device/server-blind
    │  cols: n(count), t(dwell s), ss, m2, cos, sin, td, highest_fixtime  +  cell_r2..r12
    │
    │  ── derive per tick: collapse to coarse cells ──
    ▼
coarse rollups  [ALWAYS]   one row per coarse cell:
    ├─ km_h3_agg_all_r2 / _r4 / _r6       (Σ hour+dir)   — map world/low-zoom tiles (z<8)
    ├─ km_h3_agg_all_r8 / _r10            (Σ hour+dir)   — speed-lookup flood   n, ss, m2, td
    └─ km_h3_agg_by_dir_r10              (Σ hour)        — speed-lookup by-dir   n, ss, td
    (24h_*, by_dir_* coarse rollups added only if the day/dir views measure slow at low zoom)
```
Resolutions: display bands r2(world) · r4(z<5) · r6(z<8) · r8(z<11) · r10(z<14) · r12(z≥14) —
even resolutions. Data can be worldwide, so r2 is the world/continent floor and
the slowest tile. r2/r4/r6 are pre-rolled (the slow low zooms); r8/r10/r12 read
km_h3_agg.cell_rX directly. Adds a sub-z5 r2 breakpoint band to RESOLUTION_BREAKPOINTS.

### Read path (who reads which layer)

```
viewport / flood  → live pre-rolled views (required for speed):
    map tiles all/day/dir   →  z≥8 (r8/r10/r12): km_h3_agg.cell_rX   (fast: r8~0.4s, r10~0.1s)
                               z<8  (r2/r4/r6):  all_r2 / all_r4 / all_r6 rollups   (the slow tiles)
    speed-lookup flood      →  km_h3_agg_all_r10 / _all_r8 / _by_dir_r10

exact-cell        → roll up at read time on the head (one cell, sparse, cheap):
    route-eta (route cells) →  km_h3_agg   (t1 hour+dir / t2 Σ hour / t3 Σ hour+dir, m2 re-pool)
    dashboard (cell + nbrs) →  km_h3_agg   (hour / all tiers)

status freshness  →  max(highest_fixtime) on km_h3_agg

heavy-only        →  km_h3_stats   (degrade/unavailable in light):
    map 168 time-of-week scrubber  ·  dashboard tier-1 (exact week-hour)  ·  per-device drill-down
```

### Switch (changes the injection point only — never blanks the heatmap)

```
heavy → light :  drop km_h3_stats ; ingestor injects km_h3_agg directly.
                 agg + rollups already live → INSTANT.

light → heavy :  1. calc km_h3_stats  (re-ingest fine from km_positions; agg keeps serving)
                 2. drop + recalc km_h3_agg & rollups, derived from the new km_h3_stats.
                 heavy-only features light up when (1) finishes.
```

`fuposta.h3_mode ∈ {heavy, light}` — **live** km_settings key, switchable from the settings UI.

## Consumers — verified against source

Common consumers are **mode-agnostic** (always read `km_h3_agg` + rollups, fed directly in
light or derived from the fine head in heavy):

| consumer | reads | columns |
|---|---|---|
| map all/day/dir tiles | `km_h3_agg.cell_rX` (z≥8) · `all_r2`/`all_r4`/`all_r6` (z<8) | n, ss, td |
| route-eta | `km_h3_agg`, exact res12 cell | n, ss, m2 |
| speed-lookup | `km_h3_agg_all_r10/_r8`, `_by_dir_r10` | n, ss, m2 |
| dashboard hour/all tiers | `km_h3_agg`, exact cell + neighbours | full (+cos/sin) |
| status freshness | `km_h3_agg.highest_fixtime` | — |

Heavy-only (read `km_h3_stats`; degrade in light): map 168 scrubber → day(24); dashboard
tier-1 → hour-of-day; per-device drill-down → gone.

## Weighting: n (count) + t (dwell), pipeline-wide

Both modes store two weights per cell:
- **`n`** = fix count — the sufficiency gate. Every consumer threshold stays count-based and
  unchanged (`route-eta N_FLOOR`, `speed-lookup _FILL_MIN_OBS`, `map n<30`, `dashboard T1/T2`).
- **`t`** = Σ Δt (dwell seconds, FLOAT8). Δt is the backward per-fix gap (capped at `T_CAP_S`,
  cross-chunk per-device state, computed on the *unfiltered* chunk so a stop bounds Δt) — the
  `compute_dt_s` logic from an earlier stack (commit 1dc697f), ported.

`ss / m2 / cos / sin` are **Δt-weighted** (Σ speed·Δt, etc.), so **mean speed = `sum_speed / t`**
(time-average, fix-rate-independent — a 1 Hz device no longer outweighs a 0.1 Hz one). The only
consumer change is the mean denominator `n → t`; the gates still read `n`.

This is orthogonal to heavy/light — applied to both modes (never per-mode, or `n`/`t` would
mean different things in the shared `km_h3_agg`). `n` is also the **build validation anchor**:
counts must match today exactly, so the grain/mode machinery is verifiable independent of the
new time-weighting.

m2 re-pool (across hour/dir/resolution and the heavy→agg derive) uses the **t-weighted**
parallel-variance combine: `SUM(m2) + SUM(ss²/t) − SUM(ss)²/SUM(t)` (t replaces n as the
weight). tdigest percentile weighting is a build detail (fix-sampled vs Δt-weighted).

## Ingestor

- `snapshot_settings`: add `h3_mode` (live, re-read on the devscan cadence).
- The server-aware read of `km_positions` (per-(server,device) cursor + fetch — the L3 work)
  is unchanged in both modes: id spaces overlap across servers regardless of output grain.
- Per tick, write the head + the live read views (see write path).
- On `h3_mode` change → run the switch algorithm.

## Open (build details, not blocking)

- **Exact rollup set** — trim to what the benchmark shows read-time can't serve (coarse
  all/day/by_dir + speed-lookup r8/r10); don't materialise grains an exact-cell read covers.
- **168 at low zoom (heavy)** — the map none-path on the fine head is slow at country zoom;
  pre-roll a coarse 168 view only if that view is actually used there.
