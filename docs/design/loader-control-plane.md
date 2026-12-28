---
title: Loader & Control Plane (current)
parent: Design
nav_order: 6
---

# Loader & control plane: current design

> **Status (2026-07-10):** BUILT, including the per-device-parallel catch-up pool,
> `km_connections`/`km_device_access`, and full `server_id` composite keys (state
> ledger near the end). This doc owns the control-plane table roster and, since
> 2026-07-10, the decision appendix salvaged from the retired
> pipeline-coordination.md.

Working design as of 2026-06-19, **reconciled
to the built loader 2026-06-21** (the derive-rework). **This supersedes the
"Loader contract" section in [service contracts](contracts.html).** Source of
truth for anything below: `loader/loader.py` + `loader/schema.sql`.

**Reconciled with the built code (2026-06-21).** The cursor section was updated to
match the derive-rework: `km_loader_state` is **kept** (the earlier "drop it" call
was overturned) but only stores what is not derivable (`backfill_at`, the despike
edge, and the `real_low` cache) with the backward edge derived from
`MIN(km_positions.fixtime)`. NOTIFY is removed (poll-only). The verbatim chain,
naive-UTC handling, despike core, and `km_workers` heartbeat are as built.

Companion: [auth / loader-credential / multi-server decisions](auth-loader-multiserver.html).

## Three planes

Two narrow Traccar surfaces, never a per-login or per-request dependency on
Traccar.

- **Config plane: server-manager UI (admin, config-time).** Owns
  `km_connections`. On add/refresh it calls Traccar `/api/devices` (+ grants)
  once, populating `km_devices` / `km_device_access`. Admin sets per-device
  consent. The *only* place device metadata is pulled, admin-initiated.
- **Data plane: loader (continuous).** Reads `km_connections` (which Traccar +
  credential) and `km_devices` (which devices); its Traccar calls are
  `/api/positions` and the `reports/summary` earliest probe. Writes `km_positions`.
- **Read plane: webservice (per request).** Every position read intersects
  `km_device_access`, so a user sees only their granted devices regardless of
  the loader's broad ingestion scope.

**Principle 5, refined:** the loader owns the continuous position data plane; the
server manager pulls device metadata at config-time. The rule forbids a *runtime
/ per-login* Traccar dependency, not any Traccar call ever.

### The authorization invariant (load-bearing)

**Ingestion scope ≠ read scope.** The loader's service token is admin-scope (all
devices), an *ingestion* credential. It fills `km_positions` wide and must
never widen what a *user* sees.

**Enforcement is a chokepoint, not a convention.** `km_device_access ⊆ Traccar
grants` guarantees the *contents* of the grant table, but a guarantee on
contents is worthless if a read forgets to consult it. So every position read
goes through **one shared intersection helper**, with a **guard test** that fails
if a position-/track-reading route bypasses it. (Postgres RLS is the stronger
"empty-on-forget" form and stays a later option; the chokepoint + test is the
v1.)

**Allow − block, deny-overrides.** Effective access is computed:

- **Traccar-logged-in user:** their Traccar grant list is **priority-1, the base
  allow-set** (`tc_user_device`), synced **per login *and* by the admin's connection Sync** (so a revocation does not
  wait on the revoked user re-logging in; a scheduled re-sync is not built).
  KalaMaps can only **subtract** via *blocks*; it never adds → `⊆ Traccar` holds
  by construction. **`sub → Traccar user` is a direct mapping** (Traccar is the
  IdP, so the OIDC `sub` *is* the Traccar user id); a non-Traccar IdP would break
  this, out of scope.
- **Local user** (no Traccar identity): allow-set **admin-managed**; blocks still
  subtract.
- A **block wins over a grant**. Blocks are **non-admin-only** in v1 (admins read
  via the all-devices path); documented, revisit if admin-blocking is wanted.

**Storage discipline** (mirrors `km_devices` consent): the synced allow-set is
*replace-on-sync* (scoped to `(server_id, user_id, kind='allow')`); *blocks* are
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

| From | What | Notes |
| --- | --- | --- |
| `km_connections` | `api_url`, `internal_base`, `service_token`, `enabled` per data-source row | which Traccar + credential; idle until an `enabled` data-source row or a push unit exists (the gate, no `loader.enabled`; push units: [OsmAnd ingest](osmand-ingest.html)) |
| `km_settings` (`loader.*`) | `tick_seconds`; `coverage_window_days` (default 180, window length for now-window devices, applied when a device is next set to Window); `retention_days` (default 365) + `retention_enabled` (opt-in now-all cap) | runtime knobs |
| `km_devices` | the device list for an enabled connection | loader READS it; never calls `/api/devices` |
| `km_jobs` (`loader.fetch`) | `{device_ids?, from?, to?, full_history?}` (whole history starts at `earliest_fixtime`); `progress` `{pct, device}` per fetched page; cancel takes effect between pages | discrete backfills; the manual way to pick up supplements weeks back |
| `km_loader_state` (own) + `km_positions` | `backfill_at` / `despiked_*` / `earliest_fixtime` / `grow_floor`; backward edge = `MIN(km_positions.fixtime)` | the cursor, see below |
| Traccar REST | `/api/positions?deviceId=&from=&to=` | the data call; the earliest-history probe is `reports/summary` (see the decision appendix) |
| tick clock | steady cadence | n/a |

### Outputs

| To | What | Notes |
| --- | --- | --- |
| `km_positions` | raw rows (upsert); `is_spike` set in place | the product *and* the cursor |
| `km_workers` | per-tick liveness heartbeat (`name`, `last_seen`) | one cheap UPDATE/tick; the System-page liveness source |
| `km_jobs` | status of its claimed `loader.fetch` jobs | demand-path visibility |
| `km_positions` retention deletes | drop raw below the coverage window, **only what a completed archive check confirmed** (archive-gated `reap_below`) | `trim_windows` always on; `retention()` opt-in; see retention |
| `/health` (in-process) | readiness from in-memory `last_tick` | a probe, not the liveness source |

**Dropped vs the first-cut loader:** `km_data_available` NOTIFY (consumers poll on
tick). **`km_workers` is KEPT** (dropping it was reversed; see liveness).
**`km_loader_state` is KEPT too**; the plan to drop it was overturned by the
derive-rework (the backward edge derives from `MIN(km_positions.fixtime)`, but
`backfill_at` + the despike edge + the `real_low` cache still live in the table; see
the cursor section).

### The cursor: `km_loader_state` kept, backward edge derived (updated 2026-06-21)

The "drop `km_loader_state` entirely" plan in an earlier draft was overturned by
the **derive-rework** in `loader/loader.py` + `loader/schema.sql`: `km_loader_state`
stays, but only carries what is NOT derivable from `km_positions`.

- **Catch-up cursor:** ONE forward sweep front, `km_loader_state.backfill_at`,
  advances `effective_floor → target` a chunk per tick, and **steps past empty
  gaps** (a plain `max(fixtime)` edge can't). `effective_floor = max(window_start,
  real_low)` (`window_start` = `now − window` for now-window, or `real_low` for
  now-all; `real_low` = the cached `reports/summary` earliest). `target =
  km_devices.last_fixtime` (the device's last known point, poller-refreshed).
- **The BACKWARD edge is DERIVED** from `MIN(km_positions.fixtime)` (not stored): a
  *grow* (`effective_floor < MIN`) resets the cursor to re-sweep the new lower range;
  a *shrink* is `trim_windows` drop-on-shrink (raw below the window start, MIN rises).
  Together these replace the removed stored `swept_floor` / `history_from` /
  `last_fixtime` / `last_id` cursors.
- **`grow_floor`, the grow-reset edge trigger:** the lowest coverage floor swept from
  whose rows are still held; a grow reset fires only when the new floor is *below*
  it. A sweep from the floor lowers it (`LEAST`); `trim_windows` raises it to the bound
  it reaped below (`GREATEST`), so widening a trimmed device fires exactly one grow
  (the sliding window floor stays above that bound, so shrinking or sliding fires none).
  `retention()` does not raise it: a whole-history device would re-fetch what the cap
  reaps, forever. At startup the loader raises `grow_floor` to `MIN(km_positions.fixtime)`
  for devices trimmed before this rule (a `km_pruned` row exists in
  `[grow_floor, MIN(fixtime))`); idempotent. Push units have no `km_loader_state` row. Without it a window floor landing inside a data gap re-fires the grow every tick
  forever; the re-sweep inserts nothing, so `MIN(fixtime)` never drops to the floor
  and a purely level-triggered check never settles.
- **Despike edge, stored, not derived:** `km_loader_state.despiked_fixtime` /
  `despiked_id` is the despike-resolved frontier (fixtime master, id tiebreak).
  Consumers read at or below it (`is_spike = false AND id <= despiked_id`). The
  work-queue is the `is_spike IS NULL` rows with `fixtime < now() − 300 s`; the
  frontier never advances past an open excursion (re-resolves next tick).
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

Each tick: claim a `loader.fetch` job first → run to completion (cooperative
`cancel_requested` between batches) → one pump pass → loop. Else steady-state: per device in
`km_devices` for each enabled connection → fetch since `max(fixtime)` → upsert →
despike the queue. **Per-device fetch is isolated** (one unreachable connection
must not abort the whole tick) with **backoff** on Traccar errors. On startup,
**reset orphaned `running` jobs** (a crash mid-job otherwise leaks a stuck row).
Jobs preempt steady-state. Catch-up runs on a **persistent spawn pool**
(`KM_LOADER_WORKERS`, default cpu−2): every free worker takes the next
behind-device's chunk (FIFO, **priority tier first**, `km_devices.priority`), at
most one in-flight chunk per device, and a still-behind device re-queues at the
back. A heavy device therefore holds exactly one worker while light devices race
chunk-after-chunk to the live edge, a long `full_history` backfill no longer
stalls the live edge (the per-device interleave an earlier draft deferred is
built; targets come from `catch_up_target`, i.e. `km_devices.last_fixtime` +
priority).

### Indexes (perf is part of the contract)

- `km_positions_fix_idx (server_id, deviceid, fixtime)`: resume `max()` + despike
  fixtime filter.
- the primary key `(server_id, deviceid, id)`: the despike id frontier and
  gap-detection `max(id)`, consumer clean-row reads.
- `km_positions_pending_idx (server_id, deviceid, id) WHERE is_spike IS NULL`:
  keeps the work-queue scan to *pending* rows.

## Multi-server keying: committed now, done fully

`server_id` is added to **all four** position/identity tables now (not deferred):
`km_positions`, `km_pruned` (greenfield), and `km_devices`, `km_device_access`
(built, bundled with their rework this phase, so not a standalone migration).
Done **fully or not at all**: real **composite PKs** (`(server_id, deviceid, id)`
etc.), and every `PARTITION BY deviceid` / `WHERE deviceid` / upsert conflict key
rewritten to carry `server_id` in the same pass, a `server_id` column outside
the key with the queries unchanged is the worst outcome (looks ready, silently
cross-contaminates at the first second server). **`deviceid` is unified to
`bigint`** across all four (the built tables mix `integer`/`bigint`, which would
not even FK-join). Single Traccar today; `server_id` = a text slug from
`km_connections`.

## Control-plane tables (lean set)

This is the **authoritative control-plane table roster**, `contracts.md` and
`architecture-plan.md` point here; contracts.md keeps only the DDL/semantics for
the tables it defines.

| Table | Owner (writer) | Role |
| --- | --- | --- |
| `km_connections` | server-manager UI | external systems, Traccar data-source + OIDC IdP, **roles by nullable column** (data-source: `api_url`/`internal_base`/`service_token`; IdP: `oidc_issuer`/`oidc_client_id`/`oidc_client_secret`/`oidc_enabled`). Traccar fills both halves, Authentik only the IdP half |
| `km_settings` | webservice UI | **internal** runtime toggles (`loader.*`/`pruner.*`/…) |
| `km_devices` | server-manager (sync) + user (consent) | device registry `(server_id, device_id)`; Traccar fields refreshed on sync, consent flags KalaMaps-owned and never clobbered |
| `km_device_access` | sync (allow) / admin (block) | **one table, `kind = allow \| block`**, PK `(server_id, user_id, device_id, kind)`; effective = `allow − block` (both stored; a stale allow + live block is the intended deny-override) |
| `km_users` / `km_sessions` / `km_audit` | webservice | identity |
| `km_positions` | loader | raw positions + `is_spike`; the coverage-windowed rolling raw buffer (`loader.coverage_window_days`, default 180; now-all capped by `loader.retention_days` when `retention_enabled`) |
| `km_loader_state` | loader | per-device cursor: `backfill_at` (forward sweep) + `despiked_fixtime`/`despiked_id` + `earliest_fixtime` (`real_low` cache) + `grow_floor` (grow-reset edge trigger); backward edge derived from `MIN(km_positions.fixtime)` |
| `km_pruned` | pruner | pruned visual archive (**precious, never auto-dropped**; only `pruner.rebuild` deletes it) |
| `km_pruner_state` | pruner | pruner cursor + machine state |
| `km_tiers` | webservice UI | LOD pyramid |
| `km_jobs` | shared | **a log**: discrete runs with `kind`, `params` jsonb (`device_ids`, `from`, `to`), `status`, `progress`, `result`, `worker`, `requested_by` |

**Retired:** `km_data_available` NOTIFY. **`km_loader_state` and `km_workers`
KEPT** (the plan to drop `km_loader_state` was overturned by the derive-rework).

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

**Coverage shrink (all→window, window→smaller, off): raw only, warn + grace
(2026-06-20).** Shrinking coverage moves the coverage start up; the loader reaps
`km_positions` below the new coverage start, but **only the raw buffer**. `km_pruned` (archive, never
trimmed), `km_h3_stats`, and any later derived output are left intact: they are compact
derived layers that carry full history cheaply, so there is no reason to drop them
when the raw buffer shrinks. The UI **warns** on the shrink; the reap runs on the loader's next tick,
gated by the archive check (the undo-window grace decided here is not built). If the operator also wants the
aggregates trimmed to the window, that is an explicit reingest (h3) or reprune,
**never automatic**. `off` is the same: the device leaves the loader
loop, its raw buffer reaps after the grace, the archive + aggregates persist, and
re-enabling re-fetches raw from Traccar. The pruner never auto-deletes `km_pruned`;
dropping the archive is an explicit reprune.

## Worker liveness: `km_workers` heartbeat (reinstated)

The first draft dropped `km_workers` for an in-process `/health`. That was
reversed: `restart: unless-stopped` does **not** restart an *unhealthy*
container (only an exited one), and a GIL/lock-wedged process can't serve
`/health` anyway; the exact wedge it targets is the one it can't report. So:

- **`km_workers` stays the liveness source**: the loop writes a `(name,
  last_seen)` heartbeat each tick (one cheap UPDATE). The System page
  reads it in one query (unchanged), marking a worker dead at `now − last_seen >
  3 × tick`. Robust because it's *out-of-process*.
- **Single-process worker:** the loop is PID 1, so a crash exits the container →
  Docker restarts it. (Fixes the first-cut `gunicorn`-as-PID-1 + backgrounded
  loop, where a dead loop left the container up.)
- **`/health`** (in-process daemon thread, in-memory `last_tick`) is a
  **readiness probe**, not the liveness source, useful for a manual/HEALTHCHECK
  check, but the heartbeat is what the UI trusts.

## Testing: introduced this phase

- **Despike corpus, first (zero-infra):** port the despike corpus
  (S1–S6) into `loader/tests/` and pin the facit (S1 >150 m → 0, S6 spike window
  0 kept). The vendored `loader/despike.py` is the code under test.
- **Cursor / reconciliation, against an ephemeral Postgres:** add a **Traccar
  injection seam** (`traccar_positions` → a fake yielding fixture dicts) *as part
  of* the rework, then drive `upsert → despike → derive-cursor` end to end and
  assert: overlap re-fetch is idempotent, out-of-order arrival doesn't regress
  the cursor, an open excursion stays NULL, the 300 s horizon + `DEFER_MAX_S`
  resolve correctly.
- **Pure helpers (unit):** `_row`, the naive↔aware tz boundary, missing-field →
  None.
- **Webservice (`vitest` already wired):** the status-reader and the authz
  **chokepoint guard** are the first server-route targets.
- **Not faked:** the Traccar REST contract (pagination, fixTime tz, attribute
  mutation) → an opt-in integration test gated on a reachable Traccar, skipped in
  CI.

## Status

| State | Items |
| --- | --- |
| **Built & current** | loader verbatim/UTC/despike core; `km_positions` schema; settings registry; compose service |
| **Built (reworked 2026-07)** | env token → `km_connections` (DONE); NOTIFY removed; `km_loader_state` **kept** but re-shaped by the derive-rework (`backfill_at` + despike edge + `real_low` + `grow_floor`; backward edge derived); separate `status_api`+gunicorn → single-process + `km_workers` heartbeat + `/health`; `loader.enabled` → connection gate; `deviceid` → `bigint`; **`server_id` full composite keys across the four tables** (DONE); **`km_device_access` one-table allow/block** (DONE, `kalamapsDb.ts`); **per-device-parallel catch-up** (persistent spawn pool `KM_LOADER_WORKERS` default cpu−2, per-device interleave, priority tier via `km_devices.priority` + `catch_up_target`) |
| **Decided, unbuilt** | scheduled grant re-sync; the shrink grace |
| **Resolved** | authz: allow−block, deny-overrides, per-login sync (a scheduled one is not built), direct `sub→Traccar-user`, blocks non-admin-only; keep `km_workers`; keep `km_loader_state` (derive-rework: `backfill_at` forward cursor + stored despike edge + `real_low` cache, backward edge derived from `MIN(km_positions.fixtime)`); `server_id` committed now; secrets plaintext (secure later); aggregate-endpoint exposure accepted (trusted-accounts assumption) |
| **Deferred** | secret encryption (AES later); multi-IdP selection UI; RLS for read-plane authz; the aggregate privacy-unit decision |

## Decision appendix (salvaged from pipeline-coordination.md, retired 2026-07-10)

The rest of the retired coordination doc was superseded by the built loader and
`pipeline-lifecycle.md`; these four decisions had no other home.

### Fixtime is master ordering: id is not a safe timeline

Verified against the Traccar API: `GET
/api/positions?deviceId&from&to` both *filters* and *orders by* `fixtime`. A window
straddling a known inversion (a late-arriving fix: higher `id`, earlier `fixtime`)
came back fixtime-ascending, id-NON-ascending; the late fix appears in its temporal
position, not its insertion position. Recorded data confirms the hazard: **~0.6% of
a tracker's recent rows are out of fixtime order by id, worst backstep ~2 h.** So
cursors and the coverage predicate key on `(fixtime, id)`, `fixtime` primary, `id`
only as duplicate-fixtime tiebreak and the upsert row key; there is no
id-monotonicity drop rule and no unsafe `max(id) WHERE fixtime ≤ to` translation.

The draft's companion mechanism (re-fetching a trailing overlap window each tick to
catch late arrivals) was never wired into the pump and was ruled **YAGNI**: Traccar ≥6.8 buffers each incoming location and flushes in fixtime
order, and a fully-offline device freezes `lastUpdate` so the catch-up target waits
below its buffered data (see the gotcha comment in `loader/loader.py`). Residual
cases (a wider-than-buffer disordered flush racing a fetch) are covered by raising
`server.buffering.threshold` on the Traccar side or a manual `loader.fetch`.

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
existed (`2000-01-01`). The probe is one-time per device and cached
(`km_loader_state.earliest_fixtime`). `daily=true` yields a per-day coverage
calendar (3528 rows / 1 MB / 3.1 s for a full-history run) that *could* drive
mid-history gap-skipping, deliberately unused: the forward sweep pages through
empty gaps anyway (an empty chunk still advances the cursor), at the cost of a few
empty fetches at background tick pace.

### Latency floor: two stacked 300 s horizons

| Stage | Defer | Reason |
|---|---|---|
| Loader despike | 300 s from the live edge (latest fixtime) | P2 dwell-excursion bracket needs lookahead; the trailing window stays NULL-pending |
| Pruner machine | 300 s from the despiked edge | MOVING→STOPPED exit confirmation needs lookahead, independent of despike |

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
