---
title: Loader & Control Plane
parent: Design
nav_order: 6
---

# Loader & control plane

Source of truth: `loader/loader.py` + `loader/schema.sql`. This doc owns the
control-plane table roster.

Companion: [auth / loader-credential / multi-server decisions](auth-loader-multiserver.html).

## Three planes

Stored positions never depend on Traccar at request time. The webservice's live
reads (live bridge, device details, the replay's live tail) and the grant sync at
login do ask Traccar, and degrade without it.

- **Config plane: server-manager UI (admin, config-time).** Owns `km_connections`. Sync
  reads Traccar's devices (and, with an OIDC issuer, its users and their devices) into
  `km_devices` / `km_device_access`. The webservice's device poller and an OIDC login add
  devices too; all Traccar devices arrive switched off. Admin sets coverage and consent.
- **Data plane: loader (continuous).** Reads `km_connections` (which Traccar +
  credential) and `km_devices` (which devices); its Traccar calls are
  `/api/positions` and the `reports/summary` earliest probe. Writes `km_positions`.
- **Read plane: webservice (per request).** Every position read of an account intersects
  `km_device_access` (a share link is its own grant, [Sharing](sharing.html)), so a user sees only their granted devices regardless of
  the loader's broad ingestion scope.

**Principle 5, refined:** the loader owns the continuous position data plane; no
KM service reads `traccar_db`.

### The authorisation invariant

**Ingestion scope ≠ read scope.** The loader's token sees all devices, an _ingestion_
credential. It fills `km_positions` wide and must never widen what a _user_ sees.

**Enforcement is a chokepoint, not a convention.** Every position read goes through
`authorizeDevices` or `requireDeviceAccess`, with a **guard test**
(`positionRouteAuthz.test.ts`) that fails if a route reading a position table uses neither.

**Grants** are `km_device_access` rows, effective = `allow − block`:

- An OIDC login and a connection Sync **add** the devices Traccar grants the user. They
  never remove one: a revocation in Traccar does not reach KalaMaps.
- An admin sets a user's devices under Users, which replaces the whole allow set, with any
  device, for Traccar and local accounts alike.
- A block row wins over a grant; no page or endpoint writes one.

There is no live per-request Traccar check.

The fleet-wide statistics have no device dimension and are not filtered by grants
([open points](identity-and-access.html#open-points)); per-device authorisation cannot fix
that, it needs a separate privacy-unit decision.

## Loader I/O contract

### Inputs

| From                                     | What                                                                                                                                                                                                                                                          | Notes                                                                                                                                                                      |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `km_connections`                         | `api_url`, `internal_base`, `service_token`, `enabled` per data-source row                                                                                                                                                                                    | which Traccar + credential; idle until an `enabled` data-source row or a push unit exists (the gate, no `loader.enabled`; push units: [OsmAnd ingest](osmand-ingest.html)) |
| `km_settings` (`loader.*`)               | `tick_seconds`; `coverage_window_days`; `retention_days` + `retention_enabled`; the five position filter thresholds ([registry](contracts.html#km_settings-scalar-runtime-settings))                                                                          | runtime knobs                                                                                                                                                              |
| `km_devices`                             | the device list for an enabled connection                                                                                                                                                                                                                     | loader READS it; never calls `/api/devices`                                                                                                                                |
| `km_jobs` (`loader.fetch`)               | `{server_id?, device_ids?, from?, to?, full_history?}` (whole history starts at `earliest_fixtime`; the loader's own late-upload jobs add `late_recovery`, `recon`, `follow`); `progress` `{pct, device}` per fetched page; cancel takes effect between pages | discrete backfills; the manual way to pick up supplements weeks back                                                                                                       |
| `km_jobs` (`loader.recheck`)             | `{device_ids?, from_fixtime?}`; `progress` `{pct, recheck}`; runs a slice per loop pass beside the loading                                                                                                                                                    | applies changed filter settings to stored positions                                                                                                                        |
| `km_loader_state` (own) + `km_positions` | `backfill_at` / `despiked_*` / `earliest_fixtime` / `grow_floor`; backward edge = `MIN(km_positions.fixtime)`                                                                                                                                                 | the cursor, see below                                                                                                                                                      |
| Traccar REST                             | `/api/positions?deviceId=&from=&to=`                                                                                                                                                                                                                          | the data call; the earliest-history probe is `reports/summary` (see the decision appendix)                                                                                 |
| tick clock                               | steady cadence                                                                                                                                                                                                                                                | n/a                                                                                                                                                                        |

### Outputs

| To                               | What                                                                                                               | Notes                                                         |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| `km_positions`                   | raw rows (upsert); `is_spike` set in place                                                                         | the product _and_ the cursor                                  |
| `km_workers`                     | per-tick liveness heartbeat (`name`, `last_seen`)                                                                  | one cheap UPDATE/tick; the System-page liveness source        |
| `km_jobs`                        | status and progress of `loader.fetch` and `loader.recheck`                                                         | demand-path visibility                                        |
| `km_positions` retention deletes | drop raw below the coverage window, **only what a completed archive check confirmed** (archive-gated `reap_below`) | `trim_windows` always on; `retention()` opt-in; see retention |
| `/health` (in-process)           | readiness from in-memory `last_tick`                                                                               | a probe, not the liveness source                              |

Also written: `km_devices.last_fixtime` (push units), `km_connections.last_auth_error`,
`km_file_import` ([track import](track-import.html)) and the purge of a deleted device's rows.
Consumers poll on their tick.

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
  reaps, forever. Push units have no `km_loader_state` row.
  Without it a window floor landing inside a data gap re-fires the grow every tick
  forever; the re-sweep inserts nothing, so `MIN(fixtime)` never drops to the floor
  and a purely level-triggered check never settles.
- **Despike edge, stored, not derived:** `despiked_fixtime` / `despiked_id` is the
  despike-resolved frontier (fixtime master, id tiebreak). The pruner reads below
  `despiked_fixtime`. For push units and fetch jobs the work-queue is the `is_spike IS NULL` rows older than 300 s.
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

Each tick claims a `loader.fetch` job first and runs it to completion (cooperative
`cancel_requested` between pages), gives the file import and a `loader.recheck` their turn,
then makes one pump pass. On startup, orphaned `loader.fetch` jobs are requeued. The pump takes every behind device of an enabled connection (and
every push unit) from its cursor towards its target, on a **persistent spawn
pool** (`KM_LOADER_WORKERS`, default cpu−2): every free worker takes the next
behind-device's chunk (FIFO, **priority tier first**, `km_devices.priority`), at
most one in flight per device, and a still-behind device re-queues at the back.
So a long backfill holds one worker while light devices race to the live edge.
**Per-device fetch is isolated**: a device whose Traccar call fails is skipped until the
next pass.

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
upsert conflict key includes it. `deviceid` is `bigint`; `server_id` is a text slug from
`km_connections` (push devices have one without a row there). Why:
[decisions](auth-loader-multiserver.html).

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
| `km_pruned`                             | pruner                                 | pruned visual archive (**precious, never auto-dropped**; only a device's deletion or taking out an import removes rows)                                                                                                                                                  |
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
`trim_windows` (always on) reaps below the rolling window start less a trailing 7 days
(`LOADER_TRIM_TRAIL_DAYS`); `retention()`
(opt-in `loader.retention_enabled`) caps the now-all buffer.

**Coverage shrink reaps raw only.** Shortening a window moves the
coverage start up, and the loader reaps `km_positions` below it, gated by the
archive check. `km_pruned` and the statistics made from it stay: compact derived
layers that carry full history cheaply. Nothing trims the archive but the device's
deletion, **never automatic**. Switching a device off stops its loading, for every
source, and keeps what is stored: for a phone that sends straight to KalaMaps nobody
else has the positions. Its statistics go on from the archive. Switched on again, the loader goes on at its cursor and fetches what Traccar gained in between.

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

## Open and deferred

- Decided, not built: a scheduled grant re-sync; a grace period for undo before the window
  reap.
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
(`km_loader_state.earliest_fixtime`) and refreshed with each reconciliation. Its per-day variant is not used to skip gaps: the forward sweep pages through
empty gaps anyway (an empty chunk still advances the cursor), at the cost of a few
empty fetches at background tick pace.

### Latency floor

| Stage                     | Wait                                                                         | Reason                                                                              |
| ------------------------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Catch-up target (Traccar) | up to `DEVICE_POLL_MS` (10 min)                                              | the loader loads up to `km_devices.last_fixtime`, which the device poller refreshes |
| Loader despike            | push units and fetch jobs: 300 s; catch-up: an open excursion waits one tick | P2 needs lookahead                                                                  |
| Pruner machine            | 300 s behind the despiked edge                                               | MOVING→STOPPED confirmation needs lookahead                                         |

No tick knob beats these, which is why there is no "realtime" setting. Live positions come
over the WebSocket instead.

A single forward cursor, not a per-day coverage table: the sweep is sequential per device,
so no gaps need representing.
