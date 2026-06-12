---
title: Settings & Control-Plane API Contract
parent: Design
nav_order: 2
---

# KalaMaps settings & control-plane API contract

Companion to `architecture-plan.md` (principles 2/3/6 and the
three-class config rule). Scope: the `/settings` admin area and the worker
control plane. User CRUD (`/settings/users`) is already built and stays on its
form actions — out of scope here.

The contract has two faces:

- **HTTP face** — webservice endpoints consumed by the settings UI.
- **DB face** — tables in `kalamaps_db` consumed by workers. For
  **settings and control** workers expose no HTTP APIs; these tables ARE that
  contract, and a worker that honors them is fully integrated regardless of
  packaging (plan principle 6). **Data delivery is separate**: workers may
  serve their data products over their own HTTP APIs (fuposta on :5000),
  the analytics worker on :5001) — but workers never authenticate users. **The webservice
  is the only door**: worker ports stay docker-network-only (never
  host-published), and user reads reach them solely through webservice proxy
  routes that enforce the session and inject the device scope
  (`X-Allowed-Devices` from `km_device_access`). fuposta complies today;
  the analytics worker currently violates both halves (host-published :5001, no proxy) —
  fix lands with its compose: unpublish the port + add the proxy.

## Config classes (binding rule)

| Class                                                             | Lives in                     | In this contract            |
| ----------------------------------------------------------------- | ---------------------------- | --------------------------- |
| Bootstrap/infra + secrets (DB conn, ports, NODE_ENV, OIDC secret) | `.env` only                  | read-only, redacted display |
| Runtime-tunable app settings                                      | `km_settings` (+ `km_tiers`) | read/write                  |
| Control plane (trigger runs, job status)                          | `km_jobs` (+ `km_workers`)   | create/cancel/observe       |

`km_settings` may ONLY hold keys that take effect without a process restart.
Restart-bound knobs (pool sizes, `INGESTOR_CHUNK_SIZE`, gunicorn workers) stay
in `.env` — listing them here read-only is allowed, editing is not.

---

## DB face (worker contract)

### km_settings — scalar runtime settings

```sql
CREATE TABLE IF NOT EXISTS km_settings (
    key         text PRIMARY KEY,          -- namespaced: '<service>.<name>'
    value       jsonb NOT NULL,
    updated_at  timestamptz NOT NULL DEFAULT now(),
    updated_by  bigint REFERENCES km_users(id) ON DELETE SET NULL
);
```

- Namespaces: `webservice.*`, `pruner.*`, `fuposta.*`. New services add a
  namespace; no schema change.
- **Defaults live in consumer code.** A missing key means "use your default";
  `DELETE` of a key = revert to default. The DB stores only overrides.
- **Snapshot rule (determinism):** workers read their namespace ONCE at run
  start (`SELECT key, value FROM km_settings WHERE key LIKE 'pruner.%'`) and
  never re-read mid-run. Required to keep batch ≡ incremental.
- Unknown keys are ignored by workers (forward compatibility).
- **Semantics-changing keys leave derived data mixed-era.** A key that
  changes what gets ingested/computed (e.g. `fuposta.min_speed_kmh`) applies
  only forward under the snapshot rule — existing stats keep the old
  semantics until the corresponding rebuild job runs (`fuposta.reingest`).
  The UI must say so on such keys; uniform stats require the rebuild.

Initial keys:

| key                               | type   | default | consumer                 | semantics                                                                                          |
| --------------------------------- | ------ | ------- | ------------------------ | -------------------------------------------------------------------------------------------------- |
| `webservice.registration_enabled` | bool   | false   | webservice               | graduates `KM_REGISTRATION`; env var remains as fallback until removed                             |
| `webservice.oidc_auto_enable`     | bool   | false   | webservice               | approval mode: when false, new OIDC accounts arrive disabled and need admin enablement under Users |
| `pruner.enabled`                  | bool   | true    | pruner                   | worker idles (heartbeats only) when false                                                          |
| `pruner.tick_seconds`             | number | 60      | pruner                   | loop cadence; see the [pruner contract](pruner-contract.html)                                      |
| `fuposta.min_speed_kmh`           | number | 2.0     | h3 ingestor              | applies to rows ingested AFTER the change; no retro-effect                                         |
| `fuposta.opt_in_allowed`          | bool   | true    | webservice + h3 ingestor | admin gate: may users opt devices into h3 ingestion at all (data-heavy)                            |
| `analytics.geocoding_enabled`       | bool   | true    | analytics                  | skip geocoder pass when false                                                                      |
| `analytics.opt_in_allowed`          | bool   | true    | webservice + analytics     | admin gate: may users opt devices into analytics                                                   |

### km_tiers — structured pruner config (own table per plan)

```sql
CREATE TABLE IF NOT EXISTS km_tiers (
    lod_level   int PRIMARY KEY,
    distance_m  numeric NOT NULL,
    time_min    numeric NOT NULL,
    min_zoom    int NOT NULL,             -- MVT: first zoom this level serves
    updated_at  timestamptz NOT NULL DEFAULT now()
);
```

Structured multi-row config stays relational instead of a jsonb blob in
km_settings: the pruner joins/iterates it, the MVT endpoint maps zoom→lod from
it (replaces the static `kalamapsLayerConfig` rebuild-to-change array).
Snapshot rule applies. Seeded by the pruner bootstrap with the current 9-tier
pyramid.

### km_jobs — control plane / queue

```sql
CREATE TABLE IF NOT EXISTS km_jobs (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kind          text NOT NULL,            -- '<service>.<verb>'
    params        jsonb NOT NULL DEFAULT '{}',
    status        text NOT NULL DEFAULT 'queued',
        -- queued | running | done | failed | cancel_requested | cancelled
    requested_by  bigint REFERENCES km_users(id) ON DELETE SET NULL,
    worker        text,                     -- claimer, e.g. 'pruner@<hostname>'
    created_at    timestamptz NOT NULL DEFAULT now(),
    started_at    timestamptz,
    finished_at   timestamptz,
    progress      jsonb NOT NULL DEFAULT '{}',  -- {"pct":40,"message":"loading","rows":123456}
    result        jsonb NOT NULL DEFAULT '{}'   -- summary on done, {"error": "..."} on failed
);
CREATE INDEX IF NOT EXISTS km_jobs_status_idx ON km_jobs (status, kind);
```

Worker protocol (every loop tick):

1. **Claim** (atomic, multi-worker-safe):
   ```sql
   UPDATE km_jobs SET status='running', worker=$1, started_at=now()
   WHERE id = (SELECT id FROM km_jobs
               WHERE kind = ANY($2) AND status = 'queued'
               ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED)
   RETURNING id, kind, params;
   ```
2. **Progress**: update `progress` between chunks (best effort).
3. **Cancellation is cooperative**: between chunks, re-read `status`; on
   `cancel_requested` stop cleanly and set `cancelled`. No kill semantics.
4. **Terminal guarantee**: `done`/`failed` (+`finished_at`) is always written
   (try/finally). A job stuck in `running` with a stale worker heartbeat is
   surfaced by the UI as orphaned — re-queue is a human decision, no
   auto-retry in v1.

**Wake-up (LISTEN/NOTIFY):** channel `km_jobs_events` in `kalamaps_db`;
triggers owned by the webservice bootstrap fire `pg_notify` on job INSERT
(`{"id","kind"}`) and on the transition to `cancel_requested`
(`+ "cancel": true`). Workers hold one dedicated LISTEN connection to claim
new jobs and see cancels immediately. Notify is a **latency accelerator,
never the source of truth** — delivery is on-commit, fire-and-forget, lost
while disconnected, per-database — so the poll-on-tick path above remains
the correctness guarantee. No data-plane triggers (rationale in the
[pruner contract](pruner-contract.html)).

Initial kinds:

| kind                    | params                                                                                                                                              | executor |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| `pruner.run`            | `{}` (incremental from cursor)                                                                                                                      | pruner   |
| `pruner.backfill`       | `{"from_fixtime"?: ts, "device_ids"?: [..]}`                                                                                                        | pruner   |
| `pruner.rebuild`        | `{"device_ids"?: [..]}` — delete + reprocess from id 0; the device re-enable path and the mixed-era rebuild after a tier change                     | pruner   |
| `fuposta.refresh_views` | `{"views"?: [..]}` (default: all 10 h3 mat views, worker runs them in dependency order — replaces the 10 staggered pg_cron rows)                    | fuposta  |
| `fuposta.reingest`      | `{}` — TRUNCATE `kalamaps_h3_stats` + reset ingestor cursor → full rebuild (the contract's one TRUNCATE+recompute op); manual-only, never scheduled | fuposta  |
| `fuposta.purge_device`  | `{"device_id": n}` — delete the device's h3 rows; enqueued by the webservice on opt-out                                                             | fuposta  |

NOTE dual trigger path: the analytics worker's own `/api/mobility/recalc/{device_id}`
(202, subprocess, X-Allowed-Devices-scoped) stays as the USER-facing
per-device refresh in stats views; `km_jobs` is the ADMIN/bulk/scheduled
path. Future alignment: recalc should enqueue a km_jobs row instead of
spawning directly, so all runs share one history. Same split applies to
pruner backfill: admin/bulk on the Services page; a per-device "rebuild"
shortcut in stats views may create the same `pruner.backfill` job later.

### km_schedules — recurring jobs (replaces pg_cron for KM workers)

```sql
CREATE TABLE IF NOT EXISTS km_schedules (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kind          text NOT NULL,            -- job kind to enqueue
    params        jsonb NOT NULL DEFAULT '{}',
    cron          text NOT NULL,            -- 5-field cron expression
    enabled       boolean NOT NULL DEFAULT true,
    last_enqueued timestamptz,
    updated_by    bigint REFERENCES km_users(id) ON DELETE SET NULL
);
```

- **Workers self-schedule:** each worker, every tick, reads enabled schedules
  for ITS kinds and enqueues a `km_jobs` row when due (guard via
  `last_enqueued`). No central scheduler; the webservice stays request-driven.
  A stopped worker misses its schedules — correct, since it couldn't run them
  anyway, and `km_workers` liveness surfaces the outage.
- Scheduled runs flow through `km_jobs` like manual ones — one history; the
  409 no-pile-up rule on POST applies to schedule enqueues too (skip, don't
  stack).
- UI: cron string stored; presets (hourly / nightly / weekly) are UI sugar
  that fill the string.
- pg_cron remains only for the legacy 9 LOD pruner jobs + h3 refresh until
  rollout step 6 retires them; the System cron panel is read-only
  observability of that legacy set.

### Per-device processing consent (user-level axis)

The three per-device data-processing legs and their defaults:

| Leg                   | Table it fills        | Default | User-toggleable                                              |
| --------------------- | --------------------- | ------- | ------------------------------------------------------------ |
| pruner                | `km_positions`        | **on**  | no — it IS the map (open point: opt-OUT semantics undecided) |
| h3 ingestor (fuposta) | `kalamaps_h3_stats`   | **off** | opt-in, if `fuposta.opt_in_allowed`                          |
| analytics               | staypoints/triplegs/… | **off** | opt-in, if `analytics.opt_in_allowed`                          |

Flags live on `km_devices`:

```sql
-- additions to km_devices
proc_h3      boolean NOT NULL DEFAULT false,
proc_analytics boolean NOT NULL DEFAULT false
```

**Effective-processing rule** (worker-side filter, evaluated per run):

```
processed(device, svc) =
    settings[svc.enabled]
    AND (svc == pruner
         OR (settings[svc.opt_in_allowed] AND device.proc_<svc>))
```

The ingestor and analytics worker restrict their device scope to opted-in devices; the
pruner processes all devices.

**Opt-out = purge.** Flipping a device's flag to off makes the webservice
enqueue the service's `purge_device` job (`requested_by` = the user). Derived
data for that device is deleted, not just no-longer-extended.

**Permission matrix:**

| Action                                       | User (device access via km_device_access)                        | Admin       |
| -------------------------------------------- | ---------------------------------------------------------------- | ----------- |
| Opt own device in                            | yes — IF the service is enabled AND its `opt_in_allowed` is true | yes, always |
| Opt own device out (purges)                  | yes                                                              | yes         |
| Enable/disable a service (`<svc>.enabled`)   | no                                                               | yes         |
| Allow/forbid opt-in (`<svc>.opt_in_allowed`) | no                                                               | yes         |
| Per-device recalc (analytics `/recalc`)        | yes, own devices (X-Allowed-Devices)                             | yes         |
| Queue bulk jobs / schedules / settings       | no                                                               | yes         |

Admin disabling a service or its opt-in gate does NOT auto-purge existing
opted-in data — processing merely stops (purge stays an explicit per-device
act). Toggles are audited (`device-processing-update`).

### km_workers — liveness (fixes silent-death visibility)

```sql
CREATE TABLE IF NOT EXISTS km_workers (
    name        text PRIMARY KEY,           -- 'pruner', 'fuposta-ingestor'
    last_seen   timestamptz NOT NULL,
    version     text NOT NULL DEFAULT '',
    detail      jsonb NOT NULL DEFAULT '{}' -- {"cursor": 123456, "current_job": 7}
);
```

Workers upsert every loop tick. UI marks a worker dead when
`now() - last_seen > 3 × its tick interval`. This is the contract-level fix
for the `start.sh &` silent-ingestor-death class of failure.

---

## HTTP face (settings UI ↔ webservice)

Conventions: **authorization is rights-based, never path-based** — there is no
admin URL namespace; each endpoint enforces its own
requirement in code (the control-plane endpoints below require
`locals.user.isAdmin`, else 403; device processing requires device access).
JSON bodies; errors `{ "error": "<message>" }` with 4xx/5xx; every mutation
goes through the existing `audit()` (`setting-update`, `setting-revert`,
`tiers-update`, `job-create`, `job-cancel`, `schedule-*`,
`device-processing-update`). No version prefix: this is an internal API
deployed atomically with its only client (unlike `/api/v1/mvt`).

### Settings

| Method/Path                  | Req                   | Resp                                                                          | Notes                                                                |
| ---------------------------- | --------------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `GET /api/settings`          | `?prefix=pruner.` opt | `{ settings: [{key, value, updatedAt, updatedBy}], schema: [SettingSchema] }` | overrides + registry in one call; UI renders generically from schema |
| `PUT /api/settings/{key}`    | `{ "value": <json> }` | `200 {key, value}`                                                            | 400 if key not in registry or value fails its type/range check       |
| `DELETE /api/settings/{key}` | —                     | `204`                                                                         | revert to code default                                               |

```ts
interface SettingSchema {
  key: string; // 'pruner.enabled'
  type: "boolean" | "number" | "string" | "enum";
  default: unknown; // mirror of the consumer-code default, for display
  enum?: string[];
  min?: number;
  max?: number;
  description: string;
  consumer: string; // 'pruner' | 'fuposta' | 'webservice'
}
```

The registry is one TS module in the webservice (validation lives where the
API lives); the consuming worker holds the actual default. **Adding a setting
= one registry entry + one worker default.** The UI needs no change — that is
the extension path for "settings which might arise".

### Tiers

| Method/Path      | Req                                                             | Resp                                                   |
| ---------------- | --------------------------------------------------------------- | ------------------------------------------------------ |
| `GET /api/tiers` | —                                                               | `{ tiers: [{lodLevel, distanceM, timeMin, minZoom}] }` |
| `PUT /api/tiers` | full array (replace-all, validated: unique lod/zoom, monotonic) | `200` same shape                                       |

Replace-all keeps the pyramid consistent — no per-row PATCH.

### Jobs

| Method/Path                  | Req                                  | Resp                                                                                                             |
| ---------------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `GET /api/jobs`              | `?kind=&status=&limit=50`            | `{ jobs: [Job] }` newest first                                                                                   |
| `POST /api/jobs`             | `{ "kind": "...", "params": {...} }` | `201 { job: Job }`; 400 unknown kind/bad params; 409 if an identical kind is already queued/running (no pile-up) |
| `GET /api/jobs/{id}`         | —                                    | `{ job: Job }` — UI polls this for progress                                                                      |
| `POST /api/jobs/{id}/cancel` | —                                    | `200`; only from queued/running; cooperative                                                                     |

```ts
interface Job {
  id: number;
  kind: string;
  params: Record<string, unknown>;
  status:
    | "queued"
    | "running"
    | "done"
    | "failed"
    | "cancel_requested"
    | "cancelled";
  requestedBy: number | null;
  worker: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  progress: Record<string, unknown>;
  result: Record<string, unknown>;
}
```

### Schedules

| Method/Path                  | Req                             | Resp                                                               |
| ---------------------------- | ------------------------------- | ------------------------------------------------------------------ |
| `GET /api/schedules`         | —                               | `{ schedules: [{id, kind, params, cron, enabled, lastEnqueued}] }` |
| `POST /api/schedules`        | `{kind, params, cron, enabled}` | `201` (validate kind + cron syntax; audit `schedule-create`)       |
| `PUT /api/schedules/{id}`    | same fields                     | `200` (audit `schedule-update`)                                    |
| `DELETE /api/schedules/{id}` | —                               | `204` (audit `schedule-delete`)                                    |

### Device processing

| Method/Path                        | Req                                 | Resp                                                                   | Auth                                                                                                                     |
| ---------------------------------- | ----------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `GET /api/devices/{id}/processing` | —                                   | `{ h3: bool, analytics: bool, optInAllowed: {h3: bool, analytics: bool} }` | device access required                                                                                                   |
| `PUT /api/devices/{id}/processing` | `{ "h3"?: bool, "analytics"?: bool }` | `200` same shape                                                       | device access; turning ON requires the service's `opt_in_allowed`; turning OFF always allowed and enqueues the purge job |

UI home: the user-side device view (not the admin /settings area). Any user
with access to a device may toggle it (multi-user grants: last write wins,
audited).

### Status (read-only)

| Method/Path               | Resp                                                                                                                                              |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/status/workers` | `{ workers: [{name, lastSeen, alive, version, detail}] }` from km_workers                                                                         |
| `GET /api/status/tables`  | `{ tables: [{name, rows, latestFixtime}] }` — pruned/km_positions tables + h3 stats freshness (replaces manual psql health checks)                |
| `GET /api/status/cron`    | `{ jobs: [{jobname, schedule, active, lastStatus, lastDuration}] }` from `cron.job`/`cron.job_run_details`; RETIRES with pg_cron (rollout step 6) |
| `GET /api/config`         | `{ env: [{key, value, redacted}] }` — env-class display; `*SECRET*`/`*PASSWORD*` keys masked. Read-only by contract (class 1).                    |

### Settings page composition

`/settings` sections map 1:1 onto the contract: Map/Appearance (client-side,
existing) · Users (built) · **Services** (km_settings + km_tiers editors) ·
**Jobs** (list + trigger + progress) · **System** (workers / tables / cron /
env display).

---

## Open points (decide before build, low stakes)

0. **Pruner opt-out semantics** (the one consent question still open): pruner
   is default-on and not user-toggleable — but IS there an admin-level
   per-device opt-out, and if so does it purge `km_positions` (deleting
   archive — a much heavier act than purging regenerable h3/analytics rows)?
   Recommendation: no pruner opt-out in v1; revisit with a concrete case.

1. `fuposta.refresh_views` executor: assigned to the fuposta worker (owns h3).
   Alternative: webservice runs the REFRESH itself — rejected for now to keep
   "webservice never does long-running DB work" clean.
2. Job retention: km_jobs grows append-only; v1 ships without pruning, revisit
   with a `done/failed older than N days` cleanup job once volumes are known.
3. `webservice.registration_enabled` double-source (env fallback + setting) is
   transitional; drop the env var when the settings UI ships.
