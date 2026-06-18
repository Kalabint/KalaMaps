---
title: Loader & Control Plane (current)
parent: Design
nav_order: 6
---

# Loader & control plane — current design

Working design as of 2026-06-19.
**This supersedes the "Loader contract" section in
[service contracts](contracts.html)** (env token, `km_loader_state`,
`km_data_available`, `km_workers`) — that section predates these decisions.

**Built code lags this doc.** `loader/` was built first-cut (env-based,
`km_loader_state`, separate status API, NOTIFY) and has not been reworked to the
model below. What is correct in the built loader: the verbatim chain, naive-UTC
handling, and the despike core. See **Status** at the end for the gap.

Companion: [auth / loader-credential / multi-server](auth-loader-multiserver.html)
(the `km_connections` / OIDC / keying decisions this builds on).

## Three planes

The architecture separates into three planes with **two narrow Traccar
surfaces** — never a per-login or per-request dependency on Traccar.

- **Config plane — server-manager UI (admin, config-time).** Owns
  `km_connections`. On add/refresh of a connection it calls Traccar
  `/api/devices` (and grants) once, populating `km_devices` /
  `km_device_access`. Admin sets per-device consent. This is the *only* place
  device metadata is pulled, and it is admin-initiated, not per-login.
- **Data plane — loader (continuous).** Reads `km_connections` (which Traccar +
  credential) and `km_devices` (which devices), and its *only* Traccar call is
  `/api/positions`. Writes `km_positions`.
- **Read plane — webservice (per request).** Every consumer/serving read
  intersects `km_device_access` in SQL, so a user sees only their granted
  devices regardless of the loader's broad ingestion scope.

**Principle 5, refined:** the loader owns the continuous position data plane;
the server manager pulls device metadata at config-time. The rule forbids a
*runtime / per-login* Traccar dependency, not any Traccar call ever.

### The authorization invariant (load-bearing)

**Ingestion scope ≠ read scope.** The loader's service token is admin-scope (all
devices) — an *ingestion* credential. It fills `km_positions` wide and must
never widen what a *user* sees. Enforcement: every read intersects
`km_device_access`.

**Allow − block, deny-overrides.** Effective access is computed, not stored flat:

- **Traccar-logged-in user:** their Traccar grant list is **priority-1 — the
  base allow-set** (`tc_user_device`, mapped
  `KalaMaps user → OIDC sub → Traccar user → device`, synced **per login**).
  KalaMaps can only **subtract** via *blocks* (per-user deny exceptions); it can
  never add. So **effective = Traccar grants − blocks**, and
  `km_device_access ⊆ Traccar grants` holds **by construction** — there is no
  "add" lever, so no leak is possible.
- **Local user** (no Traccar identity): allow-set is **admin-managed**; blocks
  still subtract.
- A **block wins over a grant** (deny-overrides-allow).

**Storage discipline** (same split as `km_devices` consent): the Traccar grant
set is *synced* — overwritten each login, idempotent — while *blocks* are
KalaMaps-owned and **never clobbered by a sync**. No live per-request Traccar
check (that re-couples serving + is slow); the per-login sync keeps the allow-set
fresh, so a Traccar-side revocation drops out of the base set at the user's next
login.

## Loader I/O contract

### Inputs

| From | What | Notes |
| --- | --- | --- |
| `km_connections` | per data-source row: `api_url`, `internal_base`, `service_token`, `enabled` | which Traccar + credential; idle until an `enabled` data-source row exists (this is the gate — there is no `loader.enabled`) |
| `km_settings` (`loader.*`) | `tick_seconds`, `retention_enabled` | runtime knobs |
| `km_devices` | the device list for an enabled connection | the loader READS it (server manager owns the sync); the loader never calls `/api/devices` |
| `km_jobs` (`loader.fetch`) | `{device_ids?, from?, to?, full_history?}`; `cancel_requested` = interrupt | discrete backfills / full-history |
| `km_positions` (its own output) | `max(fixtime)` per device; rows `WHERE is_spike IS NULL` | the cursor — see below |
| Traccar REST | `/api/positions?deviceId=&from=&to=` | the *only* Traccar call the loader makes |
| tick clock | steady cadence | — |

### Outputs

| To | What | Notes |
| --- | --- | --- |
| `km_positions` | raw rows (upsert, `ON CONFLICT DO NOTHING`); `is_spike` set in place | the product *and* the cursor |
| `km_jobs` | status of its claimed `loader.fetch` jobs (running → done/failed/cancelled, result) | demand-path visibility |
| `km_positions` retention deletes | drop rows older than the 1-yr buffer | gated off by default (`retention_enabled`); must never drop a row a slow consumer hasn't read |
| `/health` (in-process) | liveness from an in-memory `last_tick` | see worker liveness |

**Dropped vs the first-cut loader:** `km_loader_state` (cursor derived),
`km_data_available` NOTIFY (consumers poll on tick; the live dot goes through the
WebSocket relay, not this pipeline), `km_workers` heartbeat (see liveness).

### The cursor is two columns of `km_positions`

- **Resume fetch:** `from = max(fixtime) WHERE deviceid = X` (or seed = now − 1 yr
  if the device has no rows). Re-querying overlap is harmless (`DO NOTHING`).
- **Despike work-queue:** rows `WHERE deviceid = X AND is_spike IS NULL AND
  fixtime < now() − 300 s`, plus a lookback of resolved rows for the dwell
  window. The despike sets the flag; the open-excursion tail stays NULL and
  re-processes next tick. `is_spike IS NULL` *is* the "not yet despiked" marker —
  no `despiked_id`, no state table to desync.

### Data fidelity (verbatim chain)

No value conversion. `speed` stored in knots, `fixtime` as naive **UTC** (the DB
stores naive UTC under a UTC session — verified against the API;
the despike uses km/h internally but the stored value is raw). `geom` from
lon/lat is the only thing computed at the door. So `km_positions → km_pruned →
consumers` is byte-faithful and the map colour scale stays calibrated.

### Despike (in the loader, applied in place)

Three-pass (P0 accuracy ceiling / P1 kinematic / P2 dwell-excursion bracket;
no speed ceiling). Unlike the pruner's earlier pre-pass which dropped rows, the
loader **flags** `is_spike = true` and keeps the row (audit/evidence);
consumers read `WHERE is_spike = false`. The cursor never advances past an open
excursion (its verdict needs the next fix), bounded by a 24 h defer.

### Control flow

Each tick: claim a `loader.fetch` job first → run to completion (cooperative
`cancel_requested` between batches) → loop. Else steady-state: per device in
`km_devices` for each enabled connection → fetch since `max(fixtime)` → upsert →
despike the NULL queue. Jobs preempt steady-state; no finer priority.

### Indexes (perf is part of the contract)

- `(deviceid, fixtime)` — resume `max()` + despike fixtime filter.
- partial `(deviceid, fixtime) WHERE is_spike IS NULL` — keeps the despike
  work-queue scan to *pending* rows, not the full table.
- `(deviceid, id) WHERE is_spike = false` — consumer clean-row reads.

## Control-plane tables (lean set)

| Table | Owner (writer) | Role |
| --- | --- | --- |
| `km_connections` | server-manager UI | external systems — Traccar data-source + OIDC IdP, **roles by nullable column** (data-source half: `api_url`/`internal_base`/`service_token`; IdP half: `oidc_issuer`/`oidc_client_id`/`oidc_client_secret`/`oidc_enabled`). One row = one external system; Traccar fills both halves, Authentik only the IdP half |
| `km_settings` | webservice UI | **internal** runtime toggles (namespaced `loader.*`/`pruner.*`/…) |
| `km_devices` | server-manager (sync) + user (consent) | device registry, keyed `(server_id, device_id)`; Traccar fields (`name`/`uniqueid`/`disabled`) refreshed on sync, **KalaMaps-owned consent flags never overwritten**; consent gates the opt-in consumers (fuposta), not the loader |
| `km_device_access` | mirror-from-Traccar / admin | per-user read authz (the invariant above) |
| `km_users` / `km_sessions` / `km_audit` | webservice | identity |
| `km_positions` | loader | raw positions + `is_spike`; also the loader's cursor |
| `km_pruned` | pruner | pruned visual archive (precious) |
| `km_pruner_state` | pruner | pruner cursor + machine state (unchanged; the derived-cursor move is loader-only for now) |
| `km_tiers` | webservice UI | LOD pyramid |
| `km_jobs` | shared per protocol | **a log**, not a registry: append-only discrete runs (backfill/rebuild/analyze/full-history) with `server_id`, `device_id`, `service`, `from`, `to`, `status`, `result`, and a `params` jsonb for per-service divergence |

**Not in the set (retired):** `km_loader_state`, `km_data_available` NOTIFY,
`km_workers`.

### km_jobs vs km_devices — log vs standing state

`km_jobs` is the **log of discrete work**. Standing "what should be processed
continuously" lives on `km_devices` (per-service consent flags) — the device is
the standing unit, not a job row. For the loader specifically, even that is
implicit: it covers *all* devices of an enabled connection over the buffer
window, no per-device flag. `enabled` consent on a `(device, service)` is the
opt-out for the analytics consumers, not the loader.

## Worker liveness — in-process `/health`, no table

The status endpoint is **folded into the worker process**, not run as a separate
gunicorn alongside a backgrounded loop. Single entrypoint: the loop in the main
thread, a daemon thread serving `/health` from an **in-memory `last_tick`**.

- `/health` reads `last_tick` directly — no file, no DB, no `km_workers`.
- **Loop crashes** → the process exits → Docker `restart: unless-stopped`
  brings it back.
- **Loop wedges** (hangs without crashing) → in-memory tick goes stale →
  `/health` returns 503 → a Docker `HEALTHCHECK` on `/health` restarts it.
- System page polls each worker's `/health` (via the webservice proxy; worker
  ports stay docker-network-only).

The in-memory variable can't lie about the loop — it's the same process. This is
the **standard for all workers** (loader/pruner/fuposta), replacing the
`km_workers` heartbeat and the two-process `gunicorn + backgrounded loop` model.

## Status

| State | Items |
| --- | --- |
| **Built & current** | loader verbatim/UTC/despike core; `km_positions` schema; settings registry; compose service |
| **Built, contradicts this doc** | loader reads `LOADER_TRACCAR_*` env (→ `km_connections`); `km_loader_state` + NOTIFY in `schema.sql`/`loader.py`; separate `status_api` + gunicorn (→ in-process `/health`); `loader.enabled` setting (→ connection gate) |
| **Decided, unbuilt** | `km_connections` + server-manager UI; OIDC-config-from-DB read/cache-bust; `km_devices` loader-read + server-manager sync; `km_device_access` grant mirroring; in-process liveness across all workers; `km_jobs` `service`/`params` columns |
| **Deferred (hypothetical)** | multi-server `server_id` keying (today single-Traccar `(deviceid, id)`); secret encryption (plaintext now); multi-IdP selection UI |
| **Resolved** | authz: Traccar grants = priority-1 allow synced per-login, KalaMaps blocks subtract (never add), local users admin-managed → `⊆ Traccar` by construction |
| **Open** | whether to commit `server_id` on the *built* `km_devices`/`km_device_access` now vs defer; the exact `km_device_access` shape (synced-allow + blocks as one table with a flag, or two) |
