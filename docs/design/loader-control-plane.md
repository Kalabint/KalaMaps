---
title: Loader & Control Plane (current)
parent: Design
nav_order: 6
---

# Loader & control plane — current design

Working design as of 2026-06-19, **reconciled
and **revised before the build**. **This supersedes
the "Loader contract" section in [service contracts](contracts.html).**

**Built code lags this doc.** `loader/` is the first cut (env token,
`km_loader_state`, separate status API, NOTIFY); correct in it are the verbatim
chain, naive-UTC handling, and the despike core. Later revisions also corrected
choices made earlier — the cursor derivation, worker liveness,
and authz enforcement below differ from the first write-up. See **Status**.

Companion: [auth / loader-credential / multi-server decisions](auth-loader-multiserver.html).

## Three planes

Two narrow Traccar surfaces — never a per-login or per-request dependency on
Traccar.

- **Config plane — server-manager UI (admin, config-time).** Owns
  `km_connections`. On add/refresh it calls Traccar `/api/devices` (+ grants)
  once, populating `km_devices` / `km_device_access`. Admin sets per-device
  consent. The *only* place device metadata is pulled, admin-initiated.
- **Data plane — loader (continuous).** Reads `km_connections` (which Traccar +
  credential) and `km_devices` (which devices); its *only* Traccar call is
  `/api/positions`. Writes `km_positions`.
- **Read plane — webservice (per request).** Every position read intersects
  `km_device_access`, so a user sees only their granted devices regardless of
  the loader's broad ingestion scope.

**Principle 5, refined:** the loader owns the continuous position data plane; the
server manager pulls device metadata at config-time. The rule forbids a *runtime
/ per-login* Traccar dependency, not any Traccar call ever.

### The authorization invariant (load-bearing)

**Ingestion scope ≠ read scope.** The loader's service token is admin-scope (all
devices) — an *ingestion* credential. It fills `km_positions` wide and must
never widen what a *user* sees.

**Enforcement is a chokepoint, not a convention.** `km_device_access ⊆ Traccar
grants` guarantees the *contents* of the grant table — but a guarantee on
contents is worthless if a read forgets to consult it. So every position read
goes through **one shared intersection helper**, with a **guard test** that fails
if a position-/track-reading route bypasses it. (Postgres RLS is the stronger
"empty-on-forget" form and stays a later option; the chokepoint + test is the
v1.)

**Allow − block, deny-overrides.** Effective access is computed:

- **Traccar-logged-in user:** their Traccar grant list is **priority-1, the base
  allow-set** (`tc_user_device`), synced **per login *and* on a server-manager
  schedule** (so a revocation does not wait on the revoked user re-logging in).
  KalaMaps can only **subtract** via *blocks*; it never adds → `⊆ Traccar` holds
  by construction. **`sub → Traccar user` is a direct mapping** (Traccar is the
  IdP, so the OIDC `sub` *is* the Traccar user id); a non-Traccar IdP would break
  this — out of scope.
- **Local user** (no Traccar identity): allow-set **admin-managed**; blocks still
  subtract.
- A **block wins over a grant**. Blocks are **non-admin-only** in v1 (admins read
  via the all-devices path); documented, revisit if admin-blocking is wanted.

**Storage discipline** (mirrors `km_devices` consent): the synced allow-set is
*replace-on-sync* (scoped to `(server_id, user_id, kind='allow')`); *blocks* are
KalaMaps-owned and **never clobbered**. No live per-request Traccar check.

**Threat-model assumption (recorded, not a bug):** the aggregate/derived
endpoints (`h3-cells`, `fuposta`, `reachability`, `predict-path`, `route-eta`)
are device-agnostic and do not intersect `km_device_access`; the SvelteKit proxy
gates *login*, not per-device access. So **any logged-in account sees all-device
aggregates** — fine while every account is trusted; it returns the day a
restricted user (granted only their own device) exists. Per-device authz cannot
fix device-agnostic aggregates; that needs a separate privacy-unit decision,
out of this phase.

## Loader I/O contract

### Inputs

| From | What | Notes |
| --- | --- | --- |
| `km_connections` | `api_url`, `internal_base`, `service_token`, `enabled` per data-source row | which Traccar + credential; idle until an `enabled` data-source row exists (the gate — no `loader.enabled`) |
| `km_settings` (`loader.*`) | `tick_seconds`, `retention_enabled` | runtime knobs |
| `km_devices` | the device list for an enabled connection | loader READS it; never calls `/api/devices` |
| `km_jobs` (`loader.fetch`) | `{device_ids?, from?, to?, full_history?}`; `cancel_requested` = interrupt | discrete backfills |
| `km_positions` (own output) | `max(fixtime)` + `max(id)` per device | the cursor — see below |
| Traccar REST | `/api/positions?deviceId=&from=&to=` | the *only* Traccar call the loader makes |
| tick clock | steady cadence | — |

### Outputs

| To | What | Notes |
| --- | --- | --- |
| `km_positions` | raw rows (upsert); `is_spike` set in place | the product *and* the cursor |
| `km_workers` | per-tick liveness heartbeat (`name`, `last_seen`) | one cheap UPDATE/tick; the System-page liveness source |
| `km_jobs` | status of its claimed `loader.fetch` jobs | demand-path visibility |
| `km_positions` retention deletes | drop rows older than the buffer, **bounded by the slowest consumer cursor** | gated off by default; see retention |
| `/health` (in-process) | readiness from in-memory `last_tick` | a probe, not the liveness source |

**Dropped vs the first-cut loader:** `km_loader_state` (cursor derived),
`km_data_available` NOTIFY (consumers poll on tick). **`km_workers` is KEPT** (the
the plan to drop it was reversed — see liveness).

### The cursor is derived from `km_positions` (corrected)

- **Resume fetch:** `from = max(fixtime) WHERE deviceid = X` — **unfiltered**
  (an earlier draft filtered `is_spike IS NULL`, which jumps backward and
  re-fetches a year once the head is clean). Seed = now − 1 yr if no rows.
  **Keep a `last_id` high-water mark** to detect/repair gaps under out-of-order
  arrival — `max(fixtime)` alone is harmless for duplicate overlap but silently
  skips *holes*.
- **Despike frontier = a derived id high-water mark:** `max(id) WHERE deviceid =
  X AND is_spike IS NOT NULL`. The work-queue is rows `id > frontier` (i.e.
  `is_spike IS NULL`) with `fixtime < now() − 300 s`, plus a lookback of resolved
  rows for the dwell window. A monotonic id frontier (not the NULL *set*) bounds
  the rescan; the open-excursion tail stays NULL and re-resolves next tick.
- **Why no `km_loader_state`:** `despiked_id` was always derivable as the
  high-water mark above, so the state table was redundant, not load-bearing.
  the now-all coverage start (`earliest_fixtime`) / "seeded but empty" is the one
  thing not derivable from `km_positions` — carried as a `km_devices.seeded_at`
  marker so a no-data device is not re-seeded every tick.

### Data fidelity (verbatim chain)

No value conversion. `speed` in knots, `fixtime` naive **UTC** (the DB stores
naive UTC under a UTC session). The loader **pins
`SET TIME ZONE 'UTC'` at connect** (the despike's `EXTRACT(EPOCH FROM fixtime)`
on a naive column depends on the session tz — do not rely on the server
default). `geom` from lon/lat is the only thing computed at the door, so
`km_positions → km_pruned → consumers` is byte-faithful.

### Despike (in the loader, in place)

Three-pass (P0 accuracy / P1 kinematic / P2 dwell-excursion; no speed
ceiling). Flags `is_spike = true`, keeps the row (audit/evidence); consumers read
`WHERE is_spike = false`. The frontier never advances past an open excursion
(needs the next fix), bounded by a 24 h defer.

### Control flow

Each tick: claim a `loader.fetch` job first → run to completion (cooperative
`cancel_requested` between batches) → loop. Else steady-state: per device in
`km_devices` for each enabled connection → fetch since `max(fixtime)` → upsert →
despike the queue. **Per-device fetch is isolated** (one unreachable connection
must not abort the whole tick) with **backoff** on Traccar errors. On startup,
**reset orphaned `running` jobs** (a crash mid-job otherwise leaks a stuck row).
Jobs preempt steady-state; no finer priority — a long `full_history` backfill
stalls the live edge (accepted; per-device interleave is a later option).

### Indexes (perf is part of the contract)

- `(deviceid, fixtime)` — resume `max()` + despike fixtime filter.
- `(deviceid, id)` — the despike id frontier `max(id) WHERE is_spike IS NOT NULL`
  and gap-detection `max(id)`.
- partial `(deviceid, fixtime) WHERE is_spike IS NULL` — keeps the work-queue
  scan to *pending* rows.
- `(deviceid, id) WHERE is_spike = false` — consumer clean-row reads.

## Multi-server keying — committed now, done fully

`server_id` is added to **all four** position/identity tables now (not deferred):
`km_positions`, `km_pruned` (greenfield), and `km_devices`, `km_device_access`
(built — bundled with their rework this phase, so not a standalone migration).
Done **fully or not at all**: real **composite PKs** (`(server_id, deviceid, id)`
etc.), and every `PARTITION BY deviceid` / `WHERE deviceid` / upsert conflict key
rewritten to carry `server_id` in the same pass — a `server_id` column outside
the key with the queries unchanged is the worst outcome (looks ready, silently
cross-contaminates at the first second server). **`deviceid` is unified to
`bigint`** across all four (the built tables mix `integer`/`bigint`, which would
not even FK-join). Single Traccar today; `server_id` = a text slug from
`km_connections`.

## Control-plane tables (lean set)

| Table | Owner (writer) | Role |
| --- | --- | --- |
| `km_connections` | server-manager UI | external systems — Traccar data-source + OIDC IdP, **roles by nullable column** (data-source: `api_url`/`internal_base`/`service_token`; IdP: `oidc_issuer`/`oidc_client_id`/`oidc_client_secret`/`oidc_enabled`). Traccar fills both halves, Authentik only the IdP half |
| `km_settings` | webservice UI | **internal** runtime toggles (`loader.*`/`pruner.*`/…) |
| `km_devices` | server-manager (sync) + user (consent) | device registry `(server_id, device_id)`; Traccar fields refreshed on sync, consent flags + `seeded_at` KalaMaps-owned and never clobbered |
| `km_device_access` | sync (allow) / admin (block) | **one table, `kind = allow \| block`**, PK `(server_id, user_id, device_id, kind)`; effective = `allow − block` (both stored; a stale allow + live block is the intended deny-override) |
| `km_users` / `km_sessions` / `km_audit` | webservice | identity |
| `km_positions` | loader | raw positions + `is_spike`; also the loader's cursor |
| `km_pruned` | pruner | pruned visual archive (precious) |
| `km_pruner_state` | pruner | pruner cursor + machine state, **plus a consumer low-water mark** so loader retention is safe by construction |
| `km_tiers` | webservice UI | LOD pyramid |
| `km_jobs` | shared | **a log**: append-only discrete runs with `server_id`, `device_id`, `service`, `from`, `to`, `status`, `result`, `params` jsonb |

**Retired:** `km_loader_state`, `km_data_available` NOTIFY. **`km_workers`
KEPT.**

### km_jobs vs km_devices — log vs standing state

`km_jobs` is the **log of discrete work**. Standing "what should be processed" is
`km_devices` (per-service consent). For the loader it is implicit: all devices of
an enabled connection over the buffer window, no per-device flag.

### Retention — safe by construction

Retention deletes `km_positions` older than the buffer, but **never past the
slowest consumer's low-water mark** (a column on `km_pruner_state`; h3 and other consumers
add their own when they land). Replaces the unmeasured "1 yr > lag" assumption
the first draft relied on. Off by default until the consumer cursors are wired.

**Coverage shrink (all→window, window→smaller, off) — raw only, warn + grace
** Shrinking coverage moves the coverage start up; the loader reaps
`km_positions` below the new coverage start — but **only the raw buffer**. `km_pruned` (archive, never
trimmed), `km_h3_stats`, and side-branch output are left intact: they are compact
derived layers that carry full history cheaply, so there is no reason to drop them
when the raw buffer shrinks. The UI **warns** on the shrink and the reap is
deferred a **configurable grace** (a few minutes) as an undo window — on top of the
consumer-cursor gate, so it is doubly safe. If the operator also wants the
aggregates trimmed to the window, that is an explicit reingest (h3) or reprune,
**never automatic**. `off` is the same: the device leaves the loader
loop, its raw buffer reaps after the grace, the archive + aggregates persist, and
re-enabling re-fetches raw from Traccar. The pruner never auto-deletes `km_pruned`;
dropping the archive is an explicit reprune.

## Worker liveness — `km_workers` heartbeat

The first draft dropped `km_workers` for an in-process `/health`. That was
reversed: `restart: unless-stopped` does **not** restart an *unhealthy*
container (only an exited one), and a GIL/lock-wedged process can't serve
`/health` anyway — the exact wedge it targets is the one it can't report. So:

- **`km_workers` stays the liveness source** — the loop writes a `(name,
  last_seen)` heartbeat each tick (one cheap UPDATE; 3 rows). The System page
  reads it in one query (unchanged), marking a worker dead at `now − last_seen >
  3 × tick`. Robust because it's *out-of-process*.
- **Single-process worker:** the loop is PID 1, so a crash exits the container →
  Docker restarts it. (Fixes the first-cut `gunicorn`-as-PID-1 + backgrounded
  loop, where a dead loop left the container up.)
- **`/health`** (in-process daemon thread, in-memory `last_tick`) is a
  **readiness probe**, not the liveness source — useful for a manual/HEALTHCHECK
  check, but the heartbeat is what the UI trusts.

## Testing — introduced this phase

- **Despike corpus, first (zero-infra):** port the despike corpus
  (S1–S6) into `loader/tests/` and pin the facit (S1 >150 m → 0, S6 spike window
  0 kept). The vendored `loader/despike.py` is the code under test.
  copy** — drift between the two is otherwise undetectable.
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
| **Built, to rework** | env token → `km_connections`; `km_loader_state` + NOTIFY removed; separate `status_api`+gunicorn → single-process + `km_workers` heartbeat + `/health`; `loader.enabled` → connection gate; `deviceid` → `bigint` + `server_id` |
| **Decided, unbuilt** | `km_connections` + server-manager UI; OIDC-config-from-DB (cache-bust); `km_devices` sync + `seeded_at`; `km_device_access` one-table allow/block; `km_pruner_state` consumer low-water mark; authz chokepoint + guard test; `server_id` full composite across 4 tables; scheduled grant re-sync; the test suites above |
| **Resolved** | authz: allow−block, deny-overrides, per-login **+ scheduled** sync, direct `sub→Traccar-user`, blocks non-admin-only; keep `km_workers`; cursor = unfiltered `max(fixtime)` + derived id-frontier + `last_id`; `server_id` committed now; secrets plaintext (secure later); aggregate-endpoint exposure accepted (trusted-accounts assumption) |
| **Deferred** | secret encryption (AES later); multi-IdP selection UI; per-device-parallel loader; RLS for read-plane authz; the aggregate privacy-unit decision |
