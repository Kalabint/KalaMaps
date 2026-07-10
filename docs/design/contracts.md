---
title: Service Contracts
parent: Design
nav_order: 2
---

# KalaMaps service contracts

> **Status (2026-07-07):** data plane BUILT (loader→km_positions→km_pruned→km_h3_*). The analytics rows are ASPIRATIONAL. h3/fuposta read km_pruned (NOT km_positions).

Companion to `architecture-plan.md` (principles 2/3/5/6). One document, both
planes: the **control plane** (settings, jobs, schedules, liveness — and the
`/settings` admin area consuming them) and the **data plane** (loader →
`km_positions` → consumers). Merged from the former settings and
data-plane contracts; user CRUD (`/settings/users`) is already built and stays
on its form actions — out of scope here.

Every contract has two faces:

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
  (`X-Allowed-Devices` from `km_device_access`). fuposta complies today.
  would have violated both halves — host-published :5001, no proxy — but was
  behind the proxy with its port unpublished.)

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

## Data plane — pipeline shape

**One loader is the only Traccar client.** It copies
positions from the Traccar REST API into `km_positions`; consumers — the
pruner, the h3 ingestor, the analytics worker — never touch `traccar_db` at all. Coordination
is poll-only over durable state (no `km_data_available` NOTIFY): the loader fills
`km_positions`, and each consumer ingests from it into its own table on its own
tick (one tick of latency, never a missed event). All table names lowercase.

```
Traccar REST API ─▶ kalamaps_loader ─▶ km_positions (raw copy, coverage-windowed buffer)
                                          └─▶ kalamaps_pruner ─▶ km_pruned ─┬─▶ MVT map
                                                                            ├─▶ h3 ingestor (fuposta) ─▶ km_h3_agg (+ km_h3_stats heavy)
                                                                            └─▶ analytics worker (on-demand, future) ─▶ staypoints/triplegs/…
```

Why API-pull instead of reading `tc_positions` (absorbed from the retired
decoupling evaluation): the REST API is Traccar's intended addon surface —
schema independence, no Traccar DB credentials in KM services, and portability
to any Traccar instance. Costs accepted: positions exist twice (bounded by
the rolling buffer), and backfill is per-device (`deviceId + from + to` per
request; the API serves 200k+ positions per request, so throughput is not the
constraint). One sizing rule survives unchanged: **the buffer must cover the
slowest consumer** — a lagging consumer means extending retention, never
losing unconsumed rows.

Scope note (2026-06-13): the **despike pre-pass is BUILT** — the
chains rendered across open country on the km_pruned map). Validated
in `loader/despike.py`. The invariants are pinned by `loader/tests/test_despike.py`:
S1 >150 m 263→0, S6 fooled spike 0 kept, S3 circuit / S2 side lobe / S5 trip
untouched. The tests are the
record.

**Despike location: LOADER, not pruner (revised).** Despike runs
once at ingest in the loader and materialises an `is_spike` flag on
`km_positions`, so all three consumers (pruner, h3, trip analytics) read clean data
without each re-implementing spike rejection. The vendored copy is
`loader/despike.py` (was `pruner/despike.py`) — kept in sync with
materialised-by-absence scheme is superseded: spikes are flagged in place
(`is_spike = true`), and the pruner simply does not copy flagged rows into
`km_pruned`. `km_spikes` stays unbuilt; reject counts go to the loader log.
See the loader contract below.

## DB contract — what goes where

Everything lives in `kalamaps_db`; `traccar_db` has **no KM readers, writers,
or triggers** (plan principle 5, now total). One DSN per worker.

| Table             | Owner (sole writer) | Readers                  | Role                                                                 |
| ----------------- | ------------------- | ------------------------ | -------------------------------------------------------------------- |
| `km_positions`    | **loader**          | pruner                   | raw position copy from the Traccar API + `is_spike` despike flag; the coverage-windowed rolling buffer. h3/fuposta and analytics both read `km_pruned`, NOT this |
| `km_loader_state` | **loader**          | consumers (read cursors) | per-device loader cursor: `backfill_at` (forward sweep front), `despiked_fixtime`/`despiked_id` (despike-resolved edge), `earliest_fixtime` (`real_low` cache). The backward edge is **derived** from `MIN(km_positions.fixtime)` — the stored `swept_floor`/`history_from`/`last_*` cursors were removed (derive-rework, 2026-06-21). DDL in [Loader & Control Plane](loader-control-plane.html) / `loader/schema.sql` |
| `km_pruned`       | **pruner**          | webservice MVT, analytics  | the pruned visual archive (precious — never truncated); **analytics source, all levels** |
| `km_pruner_state` | **pruner**          | —                        | per-device cursor + machine state                                    |
| `km_tiers`        | webservice (UI)     | pruner (snapshot/run)    | the LOD pyramid — (D, T, min_zoom) per level, serves BOTH point axes |
| `km_settings`     | webservice (UI)     | all workers (snapshot)   | namespaced runtime overrides                                         |
| `km_jobs`         | shared per protocol | all workers              | demand path + backfill/rebuild/manual runs                           |
| `km_schedules`    | webservice (UI)     | workers (their kinds)    | recurring jobs                                                       |
| `km_workers`      | each worker its row | webservice               | liveness heartbeats                                                  |

Regenerable vs precious shifts with the loader: `km_positions` is
**regenerable** (refetchable from Traccar while Traccar holds the history);
`km_pruned` is the **archive** — once `km_positions` rolls, it is the only
full record (plan principle 2).

### km_settings — scalar runtime settings

```sql
CREATE TABLE IF NOT EXISTS km_settings (
    key         text PRIMARY KEY,          -- namespaced: '<service>.<name>'
    value       jsonb NOT NULL,
    updated_at  timestamptz NOT NULL DEFAULT now(),
    updated_by  bigint REFERENCES km_users(id) ON DELETE SET NULL
);
```

- Namespaces: `webservice.*`, `loader.*`, `pruner.*`, `fuposta.*`,
  `analytics.*`. New services add a namespace; no schema change.
- **Defaults live in consumer code.** A missing key means "use your default";
  `DELETE` of a key = revert to default. The DB stores only overrides.
- **Snapshot rule (determinism):** workers read their namespace ONCE at run
  start (`SELECT key, value FROM km_settings WHERE key LIKE 'pruner.%'`) and
  never re-read mid-run. Required to keep batch ≡ incremental.
- Unknown keys are ignored by workers (forward compatibility).
- **Semantics-changing keys leave derived data mixed-era.** A key that
  changes what gets ingested/computed (e.g. `fuposta.min_speed_kmh`) applies
  only forward under the snapshot rule — existing stats keep the old
  semantics until the corresponding rebuild job runs (`fuposta.reingest`,
  `pruner.rebuild` after a tier change). The UI must say so on such keys;
  uniform stats require the rebuild.

Initial keys:

| key                               | type   | default | consumer                 | semantics                                                                                          |
| --------------------------------- | ------ | ------- | ------------------------ | -------------------------------------------------------------------------------------------------- |
| `webservice.registration_enabled` | bool   | false   | webservice               | graduates `KM_REGISTRATION`; env var remains as fallback until removed                             |
| `webservice.oidc_auto_enable`     | bool   | false   | webservice               | approval mode: when false, new OIDC accounts arrive disabled and need admin enablement under Users |
| `loader.enabled`                  | bool   | true    | loader                   | worker idles (heartbeats only) when false                                                          |
| `loader.tick_seconds`             | number | 60      | loader                   | fetch cadence; effective next tick                                                                 |
| `pruner.enabled`                  | bool   | true    | pruner                   | worker idles (heartbeats only) when false                                                          |
| `pruner.tick_seconds`             | number | 60      | pruner                   | loop cadence; effective next tick                                                                  |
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
km_settings: the pruner joins/iterates it, the MVT endpoint maps zoom→level
from it (replaces the static `kalamapsLayerConfig` rebuild-to-change array).
The same 9 rows serve both point axes (`d_level`/`t_level` below). Snapshot
rule applies. Seeded with the current 9-tier pyramid (webservice today; the
pruner takes the seed over when it ships).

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

Workers may enqueue jobs themselves (`requested_by = NULL`) — that is the
demand path between services.

Initial kinds:

| kind                    | params                                                                                                                                         | executor |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| `loader.fetch`          | `{"device_ids"?: [..], "from"?: ts, "to"?: ts}` — page the range from the Traccar API into `km_positions`; `done` = "data available, go ahead" | loader   |
| `pruner.run`            | `{}` (incremental from cursor)                                                                                                                 | pruner   |
| `pruner.backfill`       | `{"from_fixtime"?: ts, "device_ids"?: [..]}` — enqueues `loader.fetch` first if `km_positions` lacks the range, proceeds on its `done`         | pruner   |
| `pruner.rebuild`        | `{"from_fixtime"?: ts, "device_ids"?: [..]}` — wipe `km_pruned` + cursor (always total per device), re-prune from `from_fixtime` (absent = full history); the device re-enable path and the mixed-era rebuild after a tier change | pruner   |
| `analytics.analyze`       | `{"device_id": n, "rerun": "auto"\|"all", "rerun_from"?: "passN"}`      | analytics  |
| `analytics.analyze_all`   | `{"rerun": "auto"}` — fleet-wide; cheap because pass_status resume only runs missing passes                                                    | analytics  |
| `fuposta.rebuild`       | `{}` — the built op (ingestor): TRUNCATE the h3 tables (heavy: `km_h3_stats, km_h3_agg, km_h3_agg_all, km_h3_agg_by_dir`) + reset the ingestor cursor → full re-ingest from `km_pruned`; also clears the light-mode device-blind residual after an opt-out. (The earlier `fuposta.refresh_views` matview-refresh kind is superseded — the ingestor live-UPSERTs the rollups per tick, no matviews to refresh) | fuposta  |
| `fuposta.purge_device`  | `{"device_id": n}` — delete the device's h3 rows; enqueued by the webservice on opt-out                                                        | fuposta  |
| `analytics.purge_device`  | `{"device_id": n}` — delete the device's staypoints/triplegs/derived rows + pass_status; enqueued by the webservice on opt-out                 | analytics  |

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
- **No pg_cron in this stack.** The legacy 9-LOD plpgsql pruner and its pg_cron
  jobs are gone (replaced by `km_pruned` + the `kalamaps_pruner` service); the h3
  rollups are live-UPSERTed by the ingestor per tick (no matview refresh; a full
  recompute is the `fuposta.rebuild` op). All recurring KM work is `km_schedules`
  (workers self-enqueue).
- The loader and pruner ship without seeded schedules — their loops are
  continuous; backfill/rebuild stay manual.

### Per-device processing consent (user-level axis)

The three per-device data-processing legs and their defaults:

| Leg                   | Table it fills        | Default | User-toggleable                                              |
| --------------------- | --------------------- | ------- | ------------------------------------------------------------ |
| pruner                | `km_pruned`           | **on**  | no — it IS the map (open point: opt-OUT semantics undecided) |
| h3 ingestor (fuposta) | `km_h3_stats`         | **off** | opt-in, if `fuposta.opt_in_allowed`                          |
| analytics               | staypoints/triplegs/… | **off** | opt-in, if `analytics.opt_in_allowed`                          |

Flags live on `km_devices` (renamed `proc_* → *_enabled`; `analytics_enabled` still
exists as an inert column but the webservice no longer reads/writes it — analytics is
a side branch):

```sql
-- on km_devices
h3_enabled       boolean NOT NULL DEFAULT false,
mobista_enabled  boolean NOT NULL DEFAULT false   -- inert in km2 (side branch)
```

**Effective-processing rule** (worker-side filter, evaluated per run):

```
processed(device, svc) =
    settings[svc.enabled]
    AND (svc == pruner
         OR (settings[svc.opt_in_allowed] AND device.<svc>_enabled))
```

The ingestor and analytics worker restrict their device scope to opted-in devices; the
pruner processes all devices (its universe = every deviceid in
`km_positions`; `km_devices` is identity/consent metadata and does not gate
it in v1).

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
    name        text PRIMARY KEY,           -- 'loader', 'pruner', 'fuposta-ingestor', 'analytics'
    last_seen   timestamptz NOT NULL,
    version     text NOT NULL DEFAULT '',
    detail      jsonb NOT NULL DEFAULT '{}' -- {"cursor": 123456, "current_job": 7}
);
```

Workers upsert every loop tick. UI marks a worker dead when
`now() - last_seen > 3 × its tick interval`. This is the contract-level fix
for the `start.sh &` silent-ingestor-death class of failure.

---

## Loader contract

> **Superseded (2026-06-19).** This section predates the loader redesign.
> The current model — `km_connections` config, `km_loader_state` **kept
> but re-shaped** (`backfill_at` forward sweep + `despiked_fixtime`/`despiked_id`
> + `earliest_fixtime`; the BACKWARD edge derived from `MIN(km_positions.fixtime)`,
> no stored `swept_floor`/`last_*`), poll-only (no `km_data_available`), in-process `/health`
> (no `km_workers`), server-manager device sync, and the ingestion-vs-read scope
> invariant — is in [Loader & Control Plane](loader-control-plane.html). Kept
> here for the decision history.

Source: Traccar REST API (`/api/devices`, `/api/positions?deviceId=&from=&to=`).
Creds: `km_connections` row (api_url + read-only service token). Nothing is
converted or computed at the door (D-CONV): speed stays knots, fixtime naive
UTC, lon/lat stored as plain float8 columns (WGS84 by convention) — the pruner
builds `km_pruned.geom` at the kept-row copy, the first place a geometry is
needed.

Steady-state loop (`loader.tick_seconds`, default 60):

1. Heartbeat `km_workers['loader']`.
2. Snapshot `loader.%` settings; `loader.enabled = false` → heartbeat only.
3. Per device: fetch positions since the `km_loader_state` cursor (paged by
   time window — the positions endpoint has no native paging), upsert into
   `km_positions` `ON CONFLICT (deviceid, id) DO NOTHING` with `is_spike = NULL`,
   advance `last_fixtime`/`last_id` in the same transaction.
4. **Despike pass**: classify rows newer than `despiked_id` but older than
   `now() − 300 s` (the P2 dwell-excursion bracket needs lookahead), set
   `is_spike = true|false`, advance `despiked_id` — never past an open
   excursion. See the despike pass below.
5. After each committed batch:
   `pg_notify('km_data_available', '{"deviceid": n, "max_id": N}')` — one
   notify per batch, not per row.

Demand path — "tell the loader what you need": a consumer or admin enqueues
`loader.fetch`; the loader claims it, pages the range in (same idempotent
upsert — refetching overlapping ranges is harmless), despikes it, and sets
`done`. That `done` — seen via poll or the `km_jobs_events` notify — IS the
"data available, go ahead" signal; the requester then ingests
`WHERE is_spike = false AND id <= despiked_id` from its own cursor.

Bootstrap depth = coverage `[coverage start, now]`, a single forward sweep
(supersedes "default 1 year"): now-all → coverage start = earliest
fixtime (full history), now-window → coverage start = `now − retention` (window
length = retention period). Retention: the loader reaps `km_positions` below the
coverage start (consumption-gated).
End-to-end lifecycle: `pipeline-lifecycle.md`.

### Despike pass (in the loader)

Three passes, cheap → expensive: **P0** one-sided accuracy ceiling (a fix
CLAIMING >100 m is unusable — needs the `accuracy` column), **P1**
implied-vs-device speed disagreement (min over both edges), **P2**
dwell-excursion bracket (frozen robust centre; excursion resolved on
return / `real_move_sec` / end of data; verdicts drift/ramp/edge/snap).
**No speed ceiling** — planes are legit. Flagged fixes stay in `km_positions`
as `is_spike = true` (classification evidence + audit), never deleted.

**`despiked_id` never advances past an OPEN excursion** (its verdict needs the
next fix), bounded by `DEFER_MAX_S` (24 h) with a strict progress guarantee.
This defer gates `despiked_id`, **not** `last_fixtime` — so consumers reading
`is_spike = false AND id <= despiked_id` get clean data without the raw live
edge stalling. `DespikeConfig` constants are **code, not settings** (same era
rule as the pruner machine). Vendored `loader/despike.py`, kept in sync with
the despike prototype.

```sql
CREATE EXTENSION IF NOT EXISTS postgis;  -- loader bootstrap; kalamaps_db needs geometry

-- AUTHORITATIVE DDL: loader/schema.sql (this block is the shape, not the source).
-- Multi-server composite keys; no geom (lon/lat plain float8, geometry is built
-- at the pruner copy); packed column order; indexes = pkey + fix_idx +
-- pending_idx (resolved/clean/h3_clean retired — pkey/fix_idx serve
-- their queries, measured).
CREATE TABLE IF NOT EXISTS km_positions (
    id          bigint NOT NULL,
    deviceid    bigint NOT NULL,
    fixtime     timestamp without time zone NOT NULL,  -- verbatim naive UTC
    lon         double precision NOT NULL,             -- verbatim WGS84
    lat         double precision NOT NULL,
    altitude    double precision,
    speed       double precision,                      -- knots, verbatim
    course      double precision,
    accuracy    double precision,                      -- despike P0
    ingested_at timestamptz NOT NULL DEFAULT now(),    -- retention clock
    server_id   text NOT NULL DEFAULT 'traccar',
    attributes  text,                                  -- verbatim JSON
    is_spike    boolean,                               -- NULL = pending; false = clean; true = spike
    PRIMARY KEY (server_id, deviceid, id)
);

CREATE TABLE IF NOT EXISTS km_loader_state (
    deviceid         integer PRIMARY KEY,
    last_fixtime     timestamptz NOT NULL,        -- sweep position / live edge (latest upserted row)
    last_id          bigint NOT NULL DEFAULT 0,
    despiked_id      bigint NOT NULL DEFAULT 0,   -- highest id where is_spike is resolved
    earliest_fixtime timestamptz,                 -- now-all coverage start; NULL = not yet probed
    updated_at       timestamptz NOT NULL DEFAULT now()
);
```

The column set is the consumers' union — **frozen** to include
`accuracy` (despike P0) and `attributes` (analytics motion/activity/charge),
since adding columns after bootstrap means refetching history. `is_spike`
materialises the despike verdict; `km_pruned` is a 1:1 copy of the
`is_spike = false` rows, so the attributes flow through to analytics. Open
point 1 (knots vs km/h, naive vs tz fixtime) still governs `speed`/`fixtime`.

## Pruner contract (first consumer)

Reads clean source positions (cursor in `km_pruner_state`) and writes
`km_pruned`. Polls on tick (no NOTIFY — `km_data_available` was retired; consumers
poll). **Current (loader landed):** the source is the loader's `km_positions`
(`is_spike = false`, env `KM_PRUNER_SOURCE_TABLE`, default `km_positions`) — the
earlier `tc_positions` source was a placeholder for when the loader was unbuilt and
is gone. `prune_gaps` re-prunes any band where `km_pruned` under-reconstructs the
clean rows (the windowed→full detector). It also exposes a read-only Flask `/status`
+ `/health` (docker-network-only) alongside the `km_workers` heartbeat.

**`km_pruned` is a 1:1 VERBATIM copy of the kept source rows** — the pruner
only DECIDES which rows survive at which level, it never transforms a value.
The column set + types mirror the source (knots speed with **no** unit
conversion, source `fixtime` type, and **no** movement/kind flag — Traccar's
motion state is already in `attributes`), plus the two LOD tags. The algorithm
uses km/h internally for its speed gate only; the stored value is the raw
source value.

### Despike — now upstream in the loader (revised)

Despike **moved from the pruner to the loader** (see the loader contract). The
pruner no longer runs a despike pre-pass; it reads already-clean rows
(`WHERE is_spike = false AND id <= km_loader_state.despiked_id`) and runs only
**two-state machine → LOD chains** per band. The despike algorithm itself is
unchanged (P0 accuracy ceiling, P1 speed disagreement, P2 dwell-excursion
bracket, no speed ceiling); only its home changed, so h3 and trip analytics get clean
input too instead of the map being the only beneficiary.

**Current state:** despike lives in `loader/despike.py` and runs in the loader; the
pruner reads already-clean rows (`is_spike = false`) and no longer vendors or runs a
despike pre-pass. (Historical: the v1 pruner read `tc_positions` and ran
the pre-pass itself because the loader did not yet exist.)

The open-excursion cursor rule (`commits never advance past an OPEN
excursion`, bounded by `DEFER_MAX_S` 24 h) now applies to the loader's
`despiked_id`, not the pruner cursor. The pruner still defers its own 300 s for
machine-state confidence — independent of despike.

> **DDL drift — see `pruner/schema.sql` for the built shape.** The block below
> predates multi-server keying and the `skipped_points` column. As built, `km_pruned`
> is keyed `(server_id, deviceid, id)` with `deviceid bigint` and carries
> `skipped_points integer` (input fixes each keep represents — feeds the density /
> completeness reconstruction the loader's archive-gated reap reads). `km_pruner_state`
> is likewise keyed `(server_id, deviceid)` and adds a `backfill_at` column.

```sql
CREATE TABLE IF NOT EXISTS km_pruned (
    id          bigint,
    deviceid    integer NOT NULL,
    fixtime     timestamp without time zone NOT NULL,  -- source type, no tz conversion
    geom        geometry NOT NULL,                     -- verbatim
    speed       double precision,                      -- knots, verbatim
    course      double precision,                      -- verbatim
    altitude    double precision,                      -- verbatim
    accuracy    double precision,                      -- verbatim
    attributes  text,                                  -- verbatim (incl. motion flag)
    d_level     smallint NOT NULL,   -- coarsest DISTANCE tier survived (0 = coarsest .. 8 = finest)
    t_level     smallint,            -- coarsest TIME cadence a dwell bead satisfies (NULL otherwise)
    PRIMARY KEY (deviceid, id)
);
CREATE INDEX IF NOT EXISTS km_pruned_d_idx    ON km_pruned (deviceid, d_level, fixtime);
CREATE INDEX IF NOT EXISTS km_pruned_t_idx    ON km_pruned (deviceid, t_level, fixtime);
CREATE INDEX IF NOT EXISTS km_pruned_geom_idx ON km_pruned USING GIST (geom);
-- Per-LOD partial GiST indexes: the single-table analogue of the 9 physical LOD
-- tables. Each holds only the rows at/coarser than its level, so a low-zoom tile
-- (whose envelope makes the plain geom index non-selective) scans a small slice.
-- The MVT query inlines `d_level <= N` as a LITERAL so these can be matched
-- (see below). lod8 = whole table, served by km_pruned_geom_idx.
CREATE INDEX IF NOT EXISTS km_pruned_geom_lod0 ON km_pruned USING GIST (geom) WHERE d_level <= 0;
CREATE INDEX IF NOT EXISTS km_pruned_geom_lod1 ON km_pruned USING GIST (geom) WHERE d_level <= 1;
CREATE INDEX IF NOT EXISTS km_pruned_geom_lod2 ON km_pruned USING GIST (geom) WHERE d_level <= 2;
CREATE INDEX IF NOT EXISTS km_pruned_geom_lod3 ON km_pruned USING GIST (geom) WHERE d_level <= 3;
CREATE INDEX IF NOT EXISTS km_pruned_geom_lod4 ON km_pruned USING GIST (geom) WHERE d_level <= 4;
CREATE INDEX IF NOT EXISTS km_pruned_geom_lod5 ON km_pruned USING GIST (geom) WHERE d_level <= 5;
CREATE INDEX IF NOT EXISTS km_pruned_geom_lod6 ON km_pruned USING GIST (geom) WHERE d_level <= 6;
CREATE INDEX IF NOT EXISTS km_pruned_geom_lod7 ON km_pruned USING GIST (geom) WHERE d_level <= 7;

CREATE TABLE IF NOT EXISTS km_pruner_state (
    deviceid           integer PRIMARY KEY,
    last_processed_id  bigint NOT NULL DEFAULT 0,   -- source high-water mark
    state              jsonb  NOT NULL DEFAULT '{}',-- two-state machine across runs
    updated_at         timestamptz NOT NULL DEFAULT now()
);
```

### d_level / t_level semantics (binding)

**The whole 9-table LOD pyramid folds into this one table.** Each legacy
`kalaMaps_<D>m_<T>min` table was a (distance, time) pair; the two columns keep
those axes separate per point instead of overloading one `lod_level`:

- `d_level` — the coarsest tier whose chained **distance** decimation the
  point survives (subset chain: each tier decimates the next finer one,
  so a point at level k exists at every finer level).
- `t_level` — the coarsest tier whose **time** cadence (`time_min`) the point
  satisfies as a dwell keepalive, same chained construction on the time axis;
  `NULL` when it serves no cadence (no sentinel values).

Numbering matches the built `km_tiers` seed: **0 = coarsest**
(8192 m / 2048 min), **8 = finest** (8 m / 64 min); both columns index the
same 9 `km_tiers` rows. Tier membership is a range check, so the MVT query is:

```sql
-- level(zoom) = max lod_level whose min_zoom <= zoom, resolved in JS (cached
-- km_tiers) and INLINED as an integer literal — a partial index only matches a
-- literal, not a bind param.
WHERE deviceid = ANY(:scope)
  AND d_level <= <level>          -- literal; matches km_pruned_geom_lodN
  AND geom && :bbox
```

Zoom in → `level` rises → points fade IN, never swap. **The `t_level` axis is
NOT OR-ed into the map query.** Tested against the legacy 9-table path, the
keepalive beads are a rounding-error fraction (~0.02% of rows) and at their
zoom levels are already covered by nearby movement points; OR-ing a second
column in defeats partial-index matching and forced a full-table scan (z7 over
full history: ~7 s → ~0.55 s once dropped). `t_level` / `km_pruned_t_idx`
remain for any future time-cadence-only consumer, but the map does not use
them.

`work_mem` is raised to **128 MB as a role default**
(`ALTER ROLE kalamaps_user SET work_mem='128MB'`) — every `kalamaps_user`
connection inherits it, so ALL read paths benefit, not just the MVT query
(`kmQueryLong` now only sets `statement_timeout=30s`; its old per-query
`SET LOCAL work_mem='32MB'` was removed, as it would cap the read path *below*
the new role default). Dense mid-zoom tiles run a snap-to-grid dedup sort that
overflows the stock 4 MB and spills to disk; the worst case is the densest z14
tile over all history (~248k rows → ~42 MB sort), which now stays in RAM (the
1-year frontend default is ~8 MB). Sizing: ceiling ~42 MB, so 128 MB is ~3× /
roughly a decade of headroom; the RAM bound is the pool cap below, not
`max_connections`. GUC precedence: `ALTER ROLE` outranks
`ALTER SYSTEM`/postgresql.conf, so only `SET LOCAL` or
`ALTER ROLE … IN DATABASE` could override it. (It removes the spill, not the
per-row geometry cost — dense tiles stay geometry-bound.) Persisted for fresh
volumes in `postgis/build/docker-entrypoint-initdb.d/05-role-config.sh` (runs
once on init: `ALTER ROLE "$POSTGRES_USER" SET work_mem='128MB'`); an existing
volume needs a manual `ALTER ROLE`. Rebuilding the postgis
image bakes the script in, but it only fires on an empty data dir.

The `kalamaps_db` pool is sized `max: 30`. This single shared pool is the
**multi-client concurrency cap** for the whole webservice — excess tile
requests queue rather than overwhelming Postgres, so it is also the multi-user
backstop. Sized for the load (~5 browsers each painting a ~15-tile
viewport ≈ 75 simultaneous requests): 30 slots ≈ 6 per browser, vs the old
`max: 5` that starved a single viewport (one slot per browser → a 5 s
staircase; with the bump, 75 requests finish in ~1.8 s). The cap is bounded by
the cluster's connection budget (`max_connections=100`, ~3 reserved), NOT by RAM (30 × 128 MB work_mem ≈ 3.8 GB) and NOT directly
holds ~20), NOT by RAM (30 × 128 MB work_mem ≈ 3.8 GB) and NOT directly
by the CPU core count — geometry-bound heavy tiles are CPU-bound past ~12 concurrent,
so the extra slots exist to keep light/empty tiles from queuing behind the
heavy ones, not to speed the heavy ones. Going higher only oversubscribes the
cores and erodes the budget other clients need.

The earlier
single-column `lod_level` draft (`points_schema.sql`) is superseded; the
T-axis chain remains the one piece without an experiment behind it.

### Run loop (behavioral contract)

Every tick (`pruner.tick_seconds`, default 60):

1. **Heartbeat** `km_workers['pruner']` (`detail`: cursor summary, last tick
   stats, current job id).
2. **Snapshot** `pruner.%` settings + `km_tiers` once — never re-read mid-run
   (snapshot rule; keeps batch ≡ incremental). `pruner.enabled = false` →
   heartbeat only.
3. **Claim** a `pruner.*` job if queued, else run the **incremental slice**:
   per device, read clean `km_positions` (`is_spike = false AND id <=
   despiked_id`) with `id > last_processed_id` in fixtime order, classify only
   fixes older than `now() − 300 s` (decision horizon — the undecided tail
   waits for the next tick), run two-state machine → both LOD chains, write.
   (Despike is upstream in the loader; the pruner reads `is_spike = false` and
   runs no despike pre-pass — see the despike note above.)
4. **Write per device-band (built v1)**: reprocess a band with backward
   `LOOKBACK` context and forward context up to now, but **commit only points
   older than the 300 s horizon** (the loader has already resolved spikes up to
   `despiked_id`), the committed band **delete-and-replaced** (DELETE the band,
   INSERT the kept source rows **verbatim** + d/t_level) in one transaction, so
   a re-run never orphans rows. This is stable and deterministic-given-the-
   window, but **not yet strictly O(new) / batch ≡ incremental** for the LOD
   chain — the persisted-machine-state refinement is the documented next
   increment.

Late arrivals (a backlog landing with fixtimes older than the device's last
classified fix): **skipped and counted** in `state.late_skipped` — the machine
never runs time backwards. A `pruner.rebuild` folds them in deterministically.
v1 rule; revisit if the counter shows real volume.

Algorithm constants (`confirm_k`, `persist_sec = 300`, `exit_budget_m`,
`settle_sec`, frozen-ref/sustained-speed/confident-calm flags — and the loader's
`DespikeConfig` thresholds) are **code, not settings** — corpus-validated
changing them silently would desynchronize archive eras. The runtime-tunable surface is `km_tiers` plus the
`loader.*`/`pruner.*` keys; a tier change is semantics-changing under the
mixed-era rule and needs `pruner.rebuild` for uniform output.

Neither loader nor pruner has an HTTP API: the loader's product is
`km_positions`, the pruner's is `km_pruned`, both read directly. Continuous
ticks do NOT create `km_jobs` rows (a row per tick is noise); tick stats land
in the heartbeat `detail`. Data freshness = loader tick + decision horizon
(300 s) + pruner tick — a faster tick cannot beat the horizon, which is why
there is no "realtime" knob.

## Wake-up: poll-only (LISTEN/NOTIFY dropped)

> **Superseded — not built (verified).** The LISTEN/NOTIFY accelerator
> below was designed but never implemented. No `pg_notify`/`LISTEN` exists in the
> loader, pruner, ingestor, or webservice; coordination is **poll-only** over durable
> state (`km_devices` desired state + per-service cursors), one tick of latency. Both
> the control-plane `km_jobs_events` and the data-plane `km_data_available` channels
> were dropped. Kept below for the design reasoning (notify was only ever an
> accelerator, never the source of truth — so dropping it costs at most one tick).

Postgres notifies, and both planes use it, differently. Semantics that shape
the design: `NOTIFY` delivers on commit, fire-and-forget — a disconnected
listener misses it forever (no replay, ~8 kB payload cap), and a channel is
scoped to ONE database. So notify is a **latency accelerator, never the
source of truth**: every worker stays poll-correct (a worker that never hears
a notify still does everything, up to one tick later).

- **Control plane** — `km_jobs_events`: triggers owned by the webservice
  bootstrap fire on job INSERT (`{"id","kind"}`) and on the transition to
  `cancel_requested` (`+ "cancel": true`). Workers hold one dedicated LISTEN
  connection (not from the pool) to claim instantly and see cancels mid-job.
- **Data plane** — `km_data_available`: emitted by the **loader process** once
  per committed batch (`{"deviceid", "max_id"}`). No per-row trigger anywhere,
  and nothing in `traccar_db` (a `tc_positions` trigger was rejected: KM
  schema in Traccar's DB, channels can't cross databases, and the 300 s
  horizon makes sub-minute latency pointless).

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

**No OpenAPI spec**: not enough API surface — one
consumer (our own frontend), shipped and tested in the same commit, so there
is no independently-moving party for a contract to protect against. Drift
shows up in the app, not in a spec. Revisit trigger: a second consumer
(mobile client, third party); the path then is pydantic models on the fuposta
endpoints (validation first, spec generated as a byproduct via spectree), not
hand-written YAML.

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
  consumer: string; // 'loader' | 'pruner' | 'fuposta' | 'analytics' | 'webservice'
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

| Method/Path               | Resp                                                                                                                                                    |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/status/health`  | `{ status: "ok"\|"degraded", db, workers: {alive, dead}, jobs: {running, queued, failedRecent} }` — one aggregated system-health read                   |
| `GET /api/status/workers` | `{ workers: [{name, lastSeen, alive, version, detail}] }` from km_workers                                                                               |
| `GET /api/status/tables`  | `{ tables: [{name, rows, latestFixtime}] }` — `km_positions` + `km_pruned` + `km_h3_agg` freshness (`status.ts:KM_HEALTH_TABLES`; `km_h3_agg` not `km_h3_stats`, since the heavy-only fine head reads empty in light mode; the legacy `traccar_db` / 9-LOD tables are retired and not shown) |
| `GET /api/config`         | `{ env: [{key, value, redacted}] }` — env-class display; `*SECRET*`/`*PASSWORD*` keys masked. Read-only by contract (class 1).                          |

### Webservice changes when the data plane ships (second)

- **MVT repoint** (rollout step 4 — DONE, default on): the tile
  source is `km_pruned`, with the zoom→level AND the snap tolerance both from
  `km_tiers` (not the static `kalamapsLayerConfig`); snap-to-grid thinning is
  retained; speed/course are served verbatim. `KM_MVT_SOURCE=legacy` reverts
  to the 9 LOD tables. The pruned path uses a 30 s tile timeout (`kmQueryLong`).
- **Registry/kinds**: add `loader.enabled`, `loader.tick_seconds`,
  `pruner.tick_seconds` to `SETTINGS_REGISTRY`; `loader.fetch`,
  `pruner.rebuild` to `KNOWN_KINDS`; add `loader` to the Services sidebar
  list. The pages render the rest with zero UI changes.
- **Status**: `GET /api/status/tables` adds `km_positions` + `km_pruned`;
  worker dots for `'loader'`/`'pruner'` light up from `km_workers`.
- **Bootstrap handover**: webservice stops seeding `km_tiers` once the pruner
  owns the seed (one-line removal, after first deploy).

### Settings page composition

`/settings` sections map 1:1 onto the contract: Map/Appearance (client-side,
existing) · Users (built) · **Services** (km_settings + km_tiers editors, plus
a live worker/output Status section) · **Jobs** (list + trigger + progress) ·
**System** (workers / tables / env display — the legacy pg_cron panel was
removed).

---

## Open points (decide before build, low stakes)

0. **Pruner opt-out semantics** (the one consent question still open): pruner
   is default-on and not user-toggleable — but IS there an admin-level
   per-device opt-out, and if so does it purge `km_pruned` (deleting archive —
   a much heavier act than purging regenerable h3/analytics rows)?
   Recommendation: no pruner opt-out in v1; revisit with a concrete case.
   Reinforced by the coverage-shrink decision (`loader-control-plane.md`
   retention): `km_pruned` is never auto-purged — dropping the archive is always
   an explicit reprune, never a side effect of opt-out or coverage change.
1. **Source-units vs the loader's "convert at the door" — RESOLVED (verbatim
   chain).** As built (`loader/schema.sql`, `pruner/schema.sql`): the loader keeps
   source units — **speed in knots**, **fixtime naive UTC**, no conversion; `geom`
   from lon/lat is the only thing computed at the door. `km_pruned` is a 1:1 copy of
   the `is_spike = false` rows, so the verbatim chain `km_positions → km_pruned →
   consumers` holds and the map colour scale stays calibrated. (The despike uses km/h
   internally; the stored value stays knots.) The earlier loader-DDL draft below that
   showed knots→km/h + `timestamptz` is superseded.
2. **`km_positions` column set — FROZEN (built).** `loader/schema.sql` carries the
   consumers' union: `lon`/`lat` (float8, **no geom** — geom is built at the pruner
   copy), `speed`, `course`, `altitude`, `accuracy` (despike P0), `attributes`
   (trip-analytics passes), `is_spike`, `ingested_at`. Indexes: pkey + fix_idx + pending_idx.
3. **Retention — RESOLVED. KalaMaps is NOT a full Traccar copy (by design).** The durability
   model, in order of record: (1) **Traccar upstream is the raw archive of record** — it
   holds full-fidelity raw history (a Traccar without cleanup config keeps
   forever; a public adopter's Traccar may differ — KalaMaps assumes upstream retains raw);
   (2) **`km_pruned` is KalaMaps's durable derived archive** (never auto-dropped; only
   `pruner.rebuild` deletes it) — but its historical DEPTH = the deepest coverage the
   device was EVER set to. It is a full-history backup ONLY where **coverage=full** ran
   at least once; under windowed-only coverage it holds just the accumulated window
   (no deep past — that history was never fetched). So `km_pruned` is what backups
   protect, but 'full backup' requires coverage=full; (3) **`km_positions`
   is a disposable coverage-windowed buffer**, refetchable from Traccar. Reap is
   archive-gated (`trim_windows` + opt-in `retention()`, both via `reap_below`, dropping a
   band only once `km_pruned` reconstructs it). **Design intent (not yet enforced):** the
   windowed reap should keep a small TRAILING raw buffer (~1 week or less) past the window
   edge, not reap flush to it, so the live edge always has recent raw. **Backup rule:**
   dump `km_pruned` + the small state tables; exclude `km_positions` + `km_h3_*`
   (regenerable). End-to-end model: `pipeline-lifecycle.md`.
4. **Loader's Traccar account**: needs an admin-scope service token in env —
   bootstrap documentation item.
5. **RESOLVED.** There is no `fuposta.refresh_views` — the ingestor live-UPSERTs
   the rollups per tick (no matviews). The fuposta job kind is `fuposta.rebuild`
   (full wipe + re-ingest from km_pruned), consumed by the ingestor.
6. Job retention: km_jobs grows append-only; v1 ships without pruning, revisit
   with a `done/failed older than N days` cleanup job once volumes are known.
7. `webservice.registration_enabled` double-source (env fallback + setting) is
   transitional; drop the env var when the settings UI ships.
