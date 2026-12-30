---
title: Loader & Control Plane (current)
parent: Design
nav_order: 6
---

# Loader & control plane: current design

Source of truth: `loader/loader.py` + `loader/schema.sql`. This doc owns the
control-plane table roster.

Companion: [auth / loader-credential / multi-server decisions](auth-loader-multiserver.html).

## Three planes

Stored positions never depend on Traccar at request time. The webservice's live
reads (live bridge, device details, the replay's live tail) and the grant sync at
login do ask Traccar, and degrade without it.

- **Config plane: server-manager UI (admin, config-time).** Owns
  `km_connections`. On add/refresh it calls Traccar `/api/devices` (+ grants)
  once, populating `km_devices` / `km_device_access`. Admin sets per-device
  consent. Traccar devices enter only this way; the webservice's device poller
  refreshes `last_fixtime`.
- **Data plane: loader (continuous).** Reads `km_connections` (which Traccar +
  credential) and `km_devices` (which devices); its Traccar calls are
  `/api/positions` and the `reports/summary` earliest probe. Writes `km_positions`.
- **Read plane: webservice (per request).** Every position read intersects
  `km_device_access`, so a user sees only their granted devices regardless of
  the loader's broad ingestion scope.

**Principle 5, refined:** the loader owns the continuous position data plane; no
KM service reads `traccar_db`.

### The authorization invariant (load-bearing)

**Ingestion scope ≠ read scope.** The loader's service token is admin-scope (all
devices), an _ingestion_ credential. It fills `km_positions` wide and must
never widen what a _user_ sees.

**Enforcement is a chokepoint, not a convention.** `km_device_access ⊆ Traccar
grants` guarantees the _contents_ of the grant table, but a guarantee on
contents is worthless if a read forgets to consult it. So every position read
goes through **one shared intersection helper**, with a **guard test** that fails
if a position-/track-reading route bypasses it. (Postgres RLS is the stronger
"empty-on-forget" form and stays a later option; the chokepoint + test is the
v1.)

**Allow − block, deny-overrides.** Effective access is computed:

- **Traccar-logged-in user:** their Traccar grant list is **priority-1, the base
  allow-set** (`tc_user_device`), synced **per login _and_ by the admin's connection Sync** (so a revocation does not
  wait on the revoked user re-logging in; a scheduled re-sync is not built).
  KalaMaps can only **subtract** via _blocks_; it never adds → `⊆ Traccar` holds
  by construction. **`sub → Traccar user` is a direct mapping** (Traccar is the
  IdP, so the OIDC `sub` _is_ the Traccar user id); a non-Traccar IdP would break
  this, out of scope.
- **Local user** (no Traccar identity): allow-set **admin-managed**; blocks still
  subtract.
- A **block wins over a grant**. Blocks are **non-admin-only** in v1 (admins read
  via the all-devices path); documented, revisit if admin-blocking is wanted.

**Storage discipline** (mirrors `km_devices` consent): the synced allow-set is
_replace-on-sync_ (scoped to `(server_id, user_id, kind='allow')`); _blocks_ are
KalaMaps-owned and **never clobbered**. No live per-request Traccar check.

**Threat-model assumption (recorded, not a bug):** the aggregate/derived
endpoints (`h3-cells`, `fuposta`, `reachability`, the statistics behind
`predict-path`, `route-eta`) are device-agnostic and do not intersect
`km_device_access`; they are gated by `requireStatsAccess` (admin, or at least one device grant). So **any account
holding a grant sees all-device aggregates**; fine while every account is
trusted; it returns the day a restricted user (granted only their own device)
exists. Per-device authz cannot fix device-agnostic aggregates; that needs a
separate privacy-unit decision, out of this phase.

## Loader I/O contract

### Inputs

| From                                     | What                                                                                                                                                                                                                                                          | Notes                                                                                                                                                                      |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `km_connections`                         | `api_url`, `internal_base`, `service_token`, `enabled` per data-source row                                                                                                                                                                                    | which Traccar + credential; idle until an `enabled` data-source row or a push unit exists (the gate, no `loader.enabled`; push units: [OsmAnd ingest](osmand-ingest.html)) |
| `km_settings` (`loader.*`)               | `tick_seconds`; `coverage_window_days` (default 180, window length for now-window devices, applied when a device is next set to Window); `retention_days` (default 365) + `retention_enabled` (opt-in now-all cap)                                            | runtime knobs                                                                                                                                                              |
| `km_devices`                             | the device list for an enabled connection                                                                                                                                                                                                                     | loader READS it; never calls `/api/devices`                                                                                                                                |
| `km_jobs` (`loader.fetch`)               | `{server_id?, device_ids?, from?, to?, full_history?}` (whole history starts at `earliest_fixtime`; the loader's own late-upload jobs add `late_recovery`, `recon`, `follow`); `progress` `{pct, device}` per fetched page; cancel takes effect between pages | discrete backfills; the manual way to pick up supplements weeks back                                                                                                       |
| `km_jobs` (`loader.recheck`) | `{device_ids?, from_fixtime?}`; `progress` `{pct, recheck}`; runs a slice per loop pass beside the loading | applies changed filter settings to stored positions |
| `km_loader_state` (own) + `km_positions` | `backfill_at` / `despiked_*` / `earliest_fixtime` / `grow_floor`; backward edge = `MIN(km_positions.fixtime)`                                                                                                                                                 | the cursor, see below                                                                                                                                                      |
| Traccar REST                             | `/api/positions?deviceId=&from=&to=`                                                                                                                                                                                                                          | the data call; the earliest-history probe is `reports/summary` (see the decision appendix)                                                                                 |
| tick clock                               | steady cadence                                                                                                                                                                                                                                                | n/a                                                                                                                                                                        |

### Outputs

| To                               | What                                                                                                               | Notes                                                         |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| `km_positions`                   | raw rows (upsert); `is_spike` set in place                                                                         | the product _and_ the cursor                                  |
| `km_workers`                     | per-tick liveness heartbeat (`name`, `last_seen`)                                                                  | one cheap UPDATE/tick; the System-page liveness source        |
| `km_jobs`                        | status of its claimed `loader.fetch` jobs                                                                          | demand-path visibility                                        |
| `km_positions` retention deletes | drop raw below the coverage window, **only what a completed archive check confirmed** (archive-gated `reap_below`) | `trim_windows` always on; `retention()` opt-in; see retention |
| `/health` (in-process)           | readiness from in-memory `last_tick`                                                                               | a probe, not the liveness source                              |

There is no `km_data_available` NOTIFY: consumers poll on their tick.

### The cursor: `km_loader_state`, backward edge derived

`km_loader_state` carries only what is not derivable from `km_positions`.

- **Catch-up cursor:** one forward sweep front, `backfill_at`, advances
  `effective_floor → target` a chunk per tick, and **steps past empty gaps** (a
  plain `max(fixtime)` edge can't). `effective_floor = max(window_start,
real_low)` (`window_start` = `now − window` for now-window, or `real_low` for
  now-all). `target = km_devices.last_fixtime` (the device's last known point,
  poller-refreshed).
- **The backward edge is derived** from `MIN(km_positions.fixtime)`: a _grow_
  (`effective_floor < MIN`) resets the cursor to re-sweep the new lower range; a
  _shrink_ is `trim_windows` drop-on-shrink (raw below the window start, MIN rises).
- **`grow_floor`, the grow-reset edge trigger:** the lowest coverage floor swept from
  whose rows are still held; a grow reset fires only when the new floor is _below_
  it. A sweep from the floor lowers it (`LEAST`); `trim_windows` raises it to the bound
  it reaped below (`GREATEST`), so widening a trimmed device fires exactly one grow
  (the sliding window floor stays above that bound, so shrinking or sliding fires none).
  `retention()` does not raise it: a whole-history device would re-fetch what the cap
  reaps, forever. At startup the loader raises `grow_floor` to `MIN(km_positions.fixtime)`
  for devices trimmed before this rule (a `km_pruned` row exists in
  `[grow_floor, MIN(fixtime))`); idempotent. Push units have no `km_loader_state` row.
  Without it a window floor landing inside a data gap re-fires the grow every tick
  forever; the re-sweep inserts nothing, so `MIN(fixtime)` never drops to the floor
  and a purely level-triggered check never settles.
- **Despike edge, stored, not derived:** `despiked_fixtime` / `despiked_id` is the
  despike-resolved frontier (fixtime master, id tiebreak). The pruner reads below
  `despiked_fixtime`. The work-queue is the `is_spike IS NULL` rows with `fixtime <
now() − 300 s`; the frontier never advances past an open excursion (re-resolves
  next tick).
- **`earliest_fixtime`** caches the `reports/summary` `real_low` probe (the one value
  not derivable from `km_positions`), so a now-all device is not re-probed every tick.

### Data fidelity (verbatim chain)

No value conversion. `speed` in knots, `fixtime` naive **UTC** (the DB stores
naive UTC under a UTC session). The loader **pins
`SET TIME ZONE 'UTC'` at connect** (the despike's `EXTRACT(EPOCH FROM fixtime)`
on a naive column depends on the session tz; do not rely on the server
default). Nothing is computed at the door (`geom` is built by the pruner at the
`km_pruned` insert), so `km_positions → km_pruned → consumers` is byte-faithful.

### Despike (in the loader, in place)

Three-pass (P0 accuracy / P1 jump / P2 dwell-excursion; no speed
ceiling). Flags `is_spike = true`, keeps the row (audit/evidence); consumers read
`WHERE is_spike = false`. The frontier never advances past an open excursion
(needs the next fix), bounded by a 24 h defer.

A Traccar device's rows are judged block by block instead (`_despike_block`): an
excursion open at a block's end is held for one more tick, then committed as kept.
Replayed over 3 days of 6 devices at 60 s a tick that drops 274 of the 1,995 fixes a
single pass drops; the rest are mostly still drifts of 2 to 15 minutes. Holding it
until it is judged would drop 1,894, but drives, tracks, hexagons and arrival
messages would wait up to 15 minutes after each departure.

### Control flow

Each tick claims a `loader.fetch` job first and runs it to completion
(cooperative `cancel_requested` between pages), then makes one pump pass. On
startup, orphaned `running` jobs are reset (a crash mid-job otherwise leaks a
stuck row). The pump takes every behind device of an enabled connection (and
every push unit) from its cursor towards its target, on a **persistent spawn
pool** (`KM_LOADER_WORKERS`, default cpu−2): every free worker takes the next
behind-device's chunk (FIFO, **priority tier first**, `km_devices.priority`), at
most one in flight per device, and a still-behind device re-queues at the back.
So a long backfill holds one worker while light devices race to the live edge.
**Per-device fetch is isolated** (one unreachable connection must not abort the
tick), with **backoff** on Traccar errors.

**Late uploads.** The pump only moves forward. Two things fetch what lands behind
it: a detector (a row Traccar received within `KM_LOADER_LATE_RECENT_S`, 600 s,
but fixed more than `KM_LOADER_LATE_SKEW_S`, 300 s, earlier) queues a
`late_recovery` fetch starting `KM_LOADER_LATE_REFETCH_S` (6 h) below, which
deepens and follows the flush; and, the guarantee, every
`KM_LOADER_RECON_INTERVAL_S` (6 h, 0 = off) each device's trailing
`KM_LOADER_RECON_WINDOW_S` (24 h) is fetched again and the earliest-history probe
refreshed.

### Indexes (perf is part of the contract)

- `km_positions_fix_idx (server_id, deviceid, fixtime)`: resume `max()` + despike
  fixtime filter.
- the primary key `(server_id, deviceid, id)`: the despike id frontier and
  gap-detection `max(id)`, consumer clean-row reads.
- `km_positions_pending_idx (server_id, deviceid, id) WHERE is_spike IS NULL`:
  keeps the work-queue scan to _pending_ rows.

## Multi-server keying

The position and identity tables (`km_positions`, `km_pruned`, `km_devices`,
`km_device_access`) carry `server_id` in **composite keys** (`(server_id,
deviceid, id)` etc.), and every `PARTITION BY deviceid` / `WHERE deviceid` /
upsert conflict key includes it: a `server_id` column outside the key with the
queries unchanged looks ready and silently cross-contaminates at the first second
server. `deviceid` is `bigint`; `server_id` is a text slug from
`km_connections`.

## Control-plane tables (lean set)

This is the **authoritative control-plane table roster**, `contracts.md` and
`architecture-plan.md` point here (other webservice tables: [Data Flow](../dataflow.html#database-tables)); contracts.md keeps only the DDL/semantics for
the tables it defines.

| Table                                   | Owner (writer)                         | Role                                                                                                                                                                                                                                                                     |
| --------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `km_connections`                        | server-manager UI                      | external systems, Traccar data-source + OIDC IdP, **roles by nullable column** (data-source: `api_url`/`internal_base`/`service_token`; IdP: `oidc_issuer`/`oidc_client_id`/`oidc_client_secret`/`oidc_enabled`). Traccar fills both halves, Authentik only the IdP half |
| `km_settings`                           | webservice UI                          | **internal** runtime toggles (`loader.*`/`pruner.*`/…)                                                                                                                                                                                                                   |
| `km_devices`                            | server-manager (sync) + user (consent) | device registry `(server_id, device_id)`; Traccar fields refreshed on sync, consent flags KalaMaps-owned and never clobbered                                                                                                                                             |
| `km_device_access`                      | sync (allow) / admin (block)           | **one table, `kind = allow \| block`**, PK `(server_id, user_id, device_id, kind)`; effective = `allow − block` (both stored; a stale allow + live block is the intended deny-override)                                                                                  |
| `km_users` / `km_sessions` / `km_audit` | webservice                             | identity                                                                                                                                                                                                                                                                 |
| `km_positions`                          | loader                                 | raw positions + `is_spike`; the coverage-windowed rolling raw buffer (`loader.coverage_window_days`, default 180; now-all capped by `loader.retention_days` when `retention_enabled`)                                                                                    |
| `km_loader_state`                       | loader                                 | per-device cursor: `backfill_at` (forward sweep) + `despiked_fixtime`/`despiked_id` + `earliest_fixtime` (`real_low` cache) + `grow_floor` (grow-reset edge trigger); backward edge derived from `MIN(km_positions.fixtime)`                                             |
| `km_pruned`                             | pruner                                 | pruned visual archive (**precious, never auto-dropped**; only `pruner.rebuild` deletes it)                                                                                                                                                                               |
| `km_pruner_state`                       | pruner                                 | pruner cursor + machine state                                                                                                                                                                                                                                            |
| `km_tiers`                              | webservice UI                          | LOD pyramid                                                                                                                                                                                                                                                              |
| `km_jobs`                               | shared                                 | **a log**: discrete runs with `kind`, `params` jsonb (`device_ids`, `from`, `to`), `status`, `progress`, `result`, `worker`, `requested_by`                                                                                                                              |

### km_jobs vs km_devices: log vs standing state

`km_jobs` is the **log of discrete work**. Standing "what should be processed" is
`km_devices` (per-service consent). For the loader it is implicit: all devices of
an enabled connection over the buffer window, no per-device flag. The log is
**unbounded by decision** (D-JOBS), no cleanup schedule; the recorded fallback if
volume ever warrants a bound is a periodic delete of done/failed rows older than N days.

### Retention: archive-gated, safe by construction

Retention deletes `km_positions` below the buffer, but **only what a completed archive
check confirmed**. The pruner's `verify_archive` checks every gap between two beads
against the cache (count and id sum equal to what the closing bead claims, no
tolerance) and re-prunes the ones that differ; after each completed pass it publishes
`verified_to` (the newest bead it checked) and `verified_since` (when the pass started)
in `km_pruner_state`. `loader.py:reap_below` deletes rows older than both the cutoff and
`verified_to` that were in the cache before `verified_since`, at most
`LOADER_REAP_CAP` (default 500 000) per call. Without those values nothing is deleted.
A row loaded after the pass started (a late upload, a supplement) waits for the next
pass, which archives it first.
`trim_windows` (always on) reaps below the rolling window start; `retention()`
(opt-in `loader.retention_enabled`) caps the now-all buffer.

**Coverage shrink reaps raw only, after a warning.** Shortening a window moves the
coverage start up, and the loader reaps `km_positions` below it, gated by the
archive check. `km_pruned` and the statistics made from it stay: compact derived
layers that carry full history cheaply. Trimming them is an explicit reprune or
rebuild, **never automatic**. Switching a device off deletes all its raw rows and
loader cursor (`reconcile_disabled`, capped per tick); `km_pruned` stays, the
ingestor takes the device out of the statistics, and re-enabling re-fetches raw
from Traccar. A grace period for undo before the reap is decided, not built.

## Worker liveness: `km_workers` heartbeat

`restart: unless-stopped` does **not** restart an _unhealthy_ container (only an
exited one), and a wedged process can't serve `/health`; the wedge it should
report is the one it can't. So:

- **`km_workers` is the liveness source**: the loop writes a `(name, last_seen)`
  heartbeat each tick. The System page marks a worker dead at `now − last_seen >
3 × tick`. Robust because it is _out-of-process_.
- **The loop is PID 1**, so a crash exits the container and Docker restarts it.
- **`/health`** (in-process daemon thread, in-memory `last_tick`) is a
  **readiness probe**, not the liveness source.

## Testing

Tests are in `loader/tests/`. The Traccar REST contract (pagination, fixTime
zone, attribute mutation) is not faked.

## Open and deferred

- Decided, not built: a scheduled grant re-sync; the shrink grace.
- Deferred: encryption of the connection secrets (stored in plain text), a
  multi-IdP selection UI, RLS for read-plane authorisation, a privacy unit for
  the aggregate endpoints.

## Decision appendix

### Fixtime is master ordering: id is not a safe timeline

Verified against the Traccar API: `GET
/api/positions?deviceId&from&to` both _filters_ and _orders by_ `fixtime`. A window
straddling a known inversion (a late-arriving fix: higher `id`, earlier `fixtime`)
came back fixtime-ascending, id-NON-ascending; the late fix appears in its temporal
position, not its insertion position. Recorded data confirms the hazard: **~0.6% of
a tracker's recent rows are out of fixtime order by id, worst backstep ~2 h.** So
cursors and the coverage predicate key on `(fixtime, id)`, `fixtime` primary, `id`
only as duplicate-fixtime tiebreak and the upsert row key; there is no
id-monotonicity drop rule and no unsafe `max(id) WHERE fixtime ≤ to` translation.

How late arrivals are fetched: "Late uploads" under Control flow.

### Earliest-history probe: `reports/summary`, never `positions?limit=1`

`GET /api/positions?deviceId=N&limit=1` ignores `limit` and streams the entire
`from`/`to` range: a wide probe (`from=2000 → now`, many rows on one device)
serialized the whole history into one response and **OOM-killed the Traccar JVM**
(`java.lang.OutOfMemoryError`; container unhealthy, restart required). Use
`GET /api/reports/summary?deviceId=N&from=<pre-device>&to=now` instead; it
aggregates server-side and never materializes raw positions: `daily=false` returns
one row whose `startTime`/`endTime` are the device's true earliest/latest fixtimes
(verified exact vs DB). Edges
are clamped to the requested range, so probe from a date safely before any device
existed (`2000-01-01`). The probe is cached per device
(`km_loader_state.earliest_fixtime`) and refreshed with each reconciliation. `daily=true` yields a per-day coverage
calendar (3528 rows / 1 MB / 3.1 s for a full-history run) that _could_ drive
mid-history gap-skipping, deliberately unused: the forward sweep pages through
empty gaps anyway (an empty chunk still advances the cursor), at the cost of a few
empty fetches at background tick pace.

### Latency floor: two stacked 300 s horizons

| Stage          | Defer                                     | Reason                                                                             |
| -------------- | ----------------------------------------- | ---------------------------------------------------------------------------------- |
| Loader despike | 300 s from the live edge (latest fixtime) | P2 dwell-excursion bracket needs lookahead; the trailing window stays NULL-pending |
| Pruner machine | 300 s from the despiked edge              | MOVING→STOPPED exit confirmation needs lookahead, independent of despike           |

**`km_pruned` freshness floor** = `loader.tick + 300 s (despike) + pruner.tick +
300 s (machine)`; **clean `km_positions` floor** = `loader.tick + 300 s`. The
pruner reading clean `km_positions` is 300 s behind the live edge, not 600 s; its
`km_pruned` consumers (h3) pay both horizons. No tick knob can beat either
floor, which is why there is no "realtime" setting.

### Why not a range-coverage table

A `km_loader_coverage(deviceid, date, fetched_at)` table can represent arbitrary
gaps, but the sweep is sequential per device (no out-of-order requirement), so a
single cursor is sufficient. Revisit only if gap-tolerant backfill becomes a
requirement.
