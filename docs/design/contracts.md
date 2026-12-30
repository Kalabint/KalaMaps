---
title: Service Contracts
parent: Design
nav_order: 2
---

# KalaMaps service contracts

Companion to `architecture-plan.md` (principles 2/3/5/6). One document, both
planes: the **control plane** (settings, jobs, liveness, and the
`/settings` admin area consuming them) and the **data plane** (loader →
`km_positions` → consumers). h3/fuposta read `km_pruned`, not `km_positions`.
Loader specifics: [Loader & Control Plane](loader-control-plane.html).

Every contract has two faces:

- **HTTP face**: webservice endpoints consumed by the settings UI.
- **DB face**: tables in `kalamaps_db` consumed by workers. For
  **settings and control** workers expose no HTTP APIs; these tables ARE that
  contract, and a worker that honors them is fully integrated regardless of
  packaging (plan principle 6). **Data delivery is separate**: workers may
  serve their data products over their own HTTP APIs (fuposta on :5000),
  but workers never authenticate users. **The webservice
  is the only door**: worker ports stay docker-network-only (never
  host-published), and user reads reach them solely through webservice proxy
  routes that enforce the session: `requireStatsAccess` lets a request
  through when the user holds at least one effective device grant (admins always
  pass); it does not filter by device. Consent is applied inside fuposta
  (opted-in devices only).

## Config classes (binding rule)

| Class                                                             | Lives in                     | In this contract            |
| ----------------------------------------------------------------- | ---------------------------- | --------------------------- |
| Bootstrap/infra + secrets (DB conn, ports, NODE_ENV, OIDC secret) | `.env` only                  | read-only, redacted display |
| Runtime-tunable app settings                                      | `km_settings` (+ `km_tiers`) | read/write                  |
| Control plane (trigger runs, job status)                          | `km_jobs` (+ `km_workers`)   | create/cancel/observe       |

`km_settings` may ONLY hold keys that take effect without a process restart.
Restart-bound knobs (pool sizes, `INGESTOR_CHUNK_SIZE`, gunicorn workers) stay
in `.env`; listing them here read-only is allowed, editing is not.

---

## Data plane: pipeline shape

**The loader is the only copier of Traccar history** (the webservice's live
reads go to Traccar too, but store no positions). It copies
positions from the Traccar REST API into `km_positions`; consumers (the
pruner, the h3 ingestor) never touch `traccar_db`. Coordination
is poll-only over durable state: each consumer ingests from `km_positions`
into its own table on its own tick (one tick of latency, never a missed event).
All table names lowercase.

```
Traccar REST API ─▶ kalamaps_loader ─▶ km_positions (raw copy, coverage-windowed buffer)
                                          └─▶ kalamaps_pruner ─▶ km_pruned ─┬─▶ MVT map
                                                                            └─▶ h3 ingestor (fuposta) ─▶ km_h3_agg (+ km_h3_stats heavy)
```

Why the REST API instead of reading `tc_positions`: it is Traccar's intended
addon surface, schema independence, no Traccar DB credentials in KM services,
and portability to any Traccar instance. Costs accepted: positions exist twice
(bounded by the rolling buffer), and backfill is per-device (`deviceId + from +
to` per request; the API serves 200k+ positions per request, so throughput is
not the constraint). **The buffer must cover the slowest consumer**; a lagging
consumer means extending retention, never losing unconsumed rows.

**Despike runs in the loader** (`loader/despike.py`), once at ingest: it flags
`is_spike` on `km_positions`, so every consumer reads clean data without its own
spike rejection, and the pruner does not copy flagged rows into `km_pruned`.
Reject counts go to the loader log; there is no `km_spikes` table. The rules are
pinned by `loader/tests/test_despike_rules.py` (invented tracks), the invariants
by `loader/tests/test_despike.py` (recorded ones): S1 >150 m 263→0, S6 fooled
spike 0 kept, S3 circuit untouched.

## DB contract: what goes where

Everything lives in `kalamaps_db`; `traccar_db` has **no KM readers, writers,
or triggers** (plan principle 5). One DSN per worker.

The **authoritative table roster** (owners, readers, roles: the lean set) lives in
[Loader & Control Plane](loader-control-plane.html). This doc stays authoritative
only for the tables whose DDL/semantics it defines below: `km_settings`,
`km_tiers`, `km_jobs`, `km_workers`, and the pruner pair
`km_pruned`/`km_pruner_state` (d/t_log2 semantics).

Regenerable vs precious: `km_positions` is
**regenerable** (refetchable from Traccar while Traccar holds the history);
`km_pruned` is the **archive**; once `km_positions` rolls, it is the only
full record (plan principle 2). `km_kept_days` (webservice) is derived from
`km_pruned` and may be emptied at any time; it checks the `pruner.*` rewrite jobs
in `km_jobs` ([Drives](drives.html), "Kept").

### km_settings: scalar runtime settings

```sql
CREATE TABLE IF NOT EXISTS km_settings (
    key         text PRIMARY KEY,          -- namespaced: '<service>.<name>'
    value       jsonb NOT NULL,
    updated_at  timestamptz NOT NULL DEFAULT now(),
    updated_by  bigint REFERENCES km_users(id) ON DELETE SET NULL
);
```

- Namespaces: `webservice.*`, `loader.*`, `pruner.*`, `fuposta.*`. New
  services add a namespace; no schema change.
- **Defaults live in consumer code.** A missing key means "use your default";
  `DELETE` of a key = revert to default. The DB stores only overrides.
- **Snapshot rule (determinism):** workers read their namespace ONCE at run
  start (`SELECT key, value FROM km_settings WHERE key LIKE 'pruner.%'`) and
  never re-read mid-run. Required to keep batch ≡ incremental.
- Unknown keys are ignored by workers (forward compatibility).
- **Semantics-changing keys leave derived data mixed-era.** A key/config that
  changes what gets computed applies only forward under the snapshot rule;
  existing output keeps the old semantics until the corresponding rebuild runs
  (a `km_tiers` change needs `pruner.backfill` for uniform output, which reaches as far back
  as `km_positions` does;
  `fuposta.h3_mode` auto-triggers its own background rebuild). The UI must say
  so on such keys.

Registry keys (as built: `src/lib/server/config/keys.ts`):

| key                               | type   | default       | consumer                 | semantics                                                                                                                                                                                                                                      |
| --------------------------------- | ------ | ------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `webservice.registration_enabled` | bool   | false         | webservice               | self-registration; without the key the env var `KM_REGISTRATION` decides                                                                                                                                                                       |
| `webservice.oidc_auto_enable`     | bool   | false         | webservice               | approval mode: when false, new OIDC accounts arrive disabled and need admin enablement under Users                                                                                                                                             |
| `webservice.map_center_lat`       | number | 47.378…       | webservice               | default map center (URL/user state wins over it); `_lon` (8.539…) and `map_zoom` (10) likewise; System edits lat+lon as one "lat, lon" row                                                                                                     |
| `webservice.speed_marks_kmh`      | string | `50, 80, 120` | webservice               | km/h lines across the speed charts (Route analysis, Drive view), orientation only; up to five whole numbers 5..300, empty = none; a user's `speedMarks` wins (`lib/shared/speedMarks.ts`)                                                      |
| `webservice.trip_gap_min`         | number | 15            | webservice               | minutes of silence that end a drive (5..120); the traffic statistics keep 15 (`km_h3_jumps_set`)                                                                                                                                               |
| `webservice.min_trip_m`           | number | 200           | webservice               | metres from its start a run needs to be a drive (50..2000)                                                                                                                                                                                     |
| `webservice.stop_min`             | number | 5             | webservice               | minutes at one place that count as standing (1..30), at most `trip_gap_min`                                                                                                                                                                    |
| `loader.jump_kmh`                 | number | 50            | loader                   | despike `jump_kmh` (20..300)                                                                                                                                                                                                                   |
| `loader.slow_excursion_kmh`       | number | 2.778         | loader                   | despike `jitter_gate_kmh` (0.5..15)                                                                                                                                                                                                            |
| `loader.drift_reach_m`            | number | 400           | loader                   | despike `drift_reach_m` (100..5000)                                                                                                                                                                                                            |
| `loader.departure_edge_kmh`       | number | 150           | loader                   | despike `edge_kmh` (60..500)                                                                                                                                                                                                                   |
| `loader.speed_share_pct`          | number | 25            | loader                   | despike `carried_share`, per cent (5..90)                                                                                                                                                                                                      |
| `loader.coverage_window_days`     | number | 180           | loader                   | rolling window for Window devices: keep `[now − window, now]` + a ~1-week trailing buffer; applied when a device is next set to Window; All-devices ignore it                                                                                  |
| `loader.tick_seconds`             | number | 60            | loader                   | steady-state poll cadence; effective next tick                                                                                                                                                                                                 |
| `loader.retention_enabled`        | bool   | false         | loader                   | opt-in cap on the now-all raw buffer: reap rows older than `retention_days` that are already archived in `km_pruned`; window devices trim by their window regardless                                                                           |
| `loader.retention_days`           | number | 365           | loader                   | the now-all age cap; only acts while `retention_enabled` is on                                                                                                                                                                                 |
| `pruner.enabled`                  | bool   | true          | pruner                   | worker idles (heartbeats only) when false                                                                                                                                                                                                      |
| `pruner.tick_seconds`             | number | 60            | pruner                   | loop cadence; effective next tick                                                                                                                                                                                                              |
| `fuposta.h3_mode`                 | enum   | light         | fuposta                  | h3 fidelity: light = device-blind, hour-of-day grain; heavy = per-device, full time-of-week grain (168-slot scrubber, drill-down). Switching triggers a background rebuild from `km_pruned` (heavy→light near-instant, light→heavy re-ingests) |
| `fuposta.opt_in_allowed`          | bool   | true          | webservice + h3 ingestor | admin gate: may users move the h3 gate of their devices at all, in either direction (data-heavy; opting out purges)                                                                                                                            |
| `osmand.auto_register`            | bool   | false         | webservice               | OsmAnd receiver (`/api/osmand`): an unknown id creates a pending (disabled) device, capped by `OSMAND_MAX_PENDING`; off = unknown id refused                                                                                                   |
| `osmand.qr_params`                | object | see registry  | webservice               | Traccar Client setup-QR parameters besides url and id; validated by `validateQrParams`                                                                                                                                                         |

### km_tiers: structured pruner config (own table per plan)

```sql
CREATE TABLE IF NOT EXISTS km_tiers (
    log2_m      int PRIMARY KEY,        -- log2(distance_m); coarse is the HIGH number
    distance_m  numeric NOT NULL,
    time_min    numeric NOT NULL,
    min_zoom    int NOT NULL,             -- MVT: first zoom this tier serves
    updated_at  timestamptz NOT NULL DEFAULT now()
);
```

Structured multi-row config stays relational instead of a jsonb blob in
km_settings: the pruner joins/iterates it, the MVT endpoint maps zoom→level
from it.
The same rows serve both point axes (`d_log2`/`t_log2` below). Snapshot
rule applies. Webservice (`kalamapsDb.ts` `TIER_SEED`) and pruner
(`pruner.py` `TIER_SEED`) each seed the identical ladder if the table is
empty, so whichever bootstraps first wins and the other is a no-op. Ladder
values and the keying rationale: [LOD tier ladder](lod-tier-ladder.html).

### km_jobs: control plane / queue

```sql
CREATE TABLE IF NOT EXISTS km_jobs (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kind          text NOT NULL,            -- '<service>.<verb>'
    params        jsonb NOT NULL DEFAULT '{}',
    status        text NOT NULL DEFAULT 'queued',
        -- queued | running | done | succeeded | failed | cancel_requested | cancelled
    requested_by  bigint REFERENCES km_users(id) ON DELETE SET NULL,
    worker        text,                     -- claimer, e.g. 'pruner@<hostname>'
    created_at    timestamptz NOT NULL DEFAULT now(),
    started_at    timestamptz,
    finished_at   timestamptz,
    progress      jsonb NOT NULL DEFAULT '{}',  -- {"pct":40,"message":"device 12","rows":123456}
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
4. **Terminal guarantee**: a success terminal (`done`: the fuposta ingestor
   writes `succeeded`) or `failed` (+`finished_at`) is always written
   (try/finally); the pruner writes it on a fresh connection when the job
   lost its own. The UI does not detect orphans: a job left `running` by a
   dead worker is cleaned up by its service. The loader requeues an orphaned
   `loader.fetch` at startup (a fetch is idempotent); a `loader.recheck` stays `running`
   and goes on from the place kept in its `progress`. The pruner marks its
   own `failed` (`abandoned: worker restarted or lost its connection`) at
   startup and between jobs, never requeued: re-queue is a human decision.

Workers may enqueue jobs themselves (`requested_by = NULL`); that is the
demand path between services.

Job kinds (as built: `src/lib/server/jobs.ts:KNOWN_KINDS`):

| kind              | params                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | executor |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| `loader.fetch`    | `{"device_ids"?: [..], "from"?: ts, "to"?: ts, "full_history"?: true}`: page the range (whole history: from the device's first position) from the Traccar API into `km_positions`, reporting `progress` `{pct, device}` per page; `done` = "data available, go ahead"                                                                                                                                                                                                                                                                                                                                                                                                                                | loader   |
| `loader.recheck`  | `{"device_ids"?: [..], "from_fixtime"?: ts}`: despike the stored positions again with the settings in force, a block of days at a time, newest first; writes `is_spike` only where the answer changes, never on pending rows or within `real_move_sec` of a live frontier; then queues `pruner.backfill` for what changed (also when cancelled); result `{checked, dropped, restored}`                                                                                                                                                                                                                                                                                                               | loader   |
| `pruner.run`      | `{}`: incremental passes until nothing is behind                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | pruner   |
| `pruner.backfill` | `{"from_fixtime"?: ts, "device_ids"?: [..]}`: prunes the range from `km_positions` (as loaded), newest first, devices in parallel; absent `from_fixtime` = from the oldest row; each device only up to the incremental path's ceiling (checked for jumps), one with nothing checked is left alone. In pieces, each computed, checked (claims add up to the piece's clean rows, else rollback and `failed`) and swapped in one transaction, so a cancel or crash leaves a complete archive. A bead whose input row is gone is never deleted: the walk ends at a device's first clean row, and a piece further up with such beads stays as it is (result `left`; [lifecycle](pipeline-lifecycle.html)) | pruner   |
| `fuposta.rebuild` | `{}`: wipe ALL derived h3 state (agg tables, `km_device_hour_cells`, `km_h3_jumps` + h3 cursors, one tx); the ingestor's live loop then re-ingests from `km_pruned`. Manual only: a device leaving the h3 set and a change of the rules (`RULES_VERSION`) are merged in cell by cell instead (`km_h3_remake` through the cell queue `km_h3_todo`), the statistics serving meanwhile. Writes `succeeded` as its terminal                                                                                                                                                                                                                                                                              | fuposta  |

Internal kinds, not in `KNOWN_KINDS` and not creatable from the API: `pruner.reprune` (queued by the loader with `import` in its params: re-prunes the span, see [track import](track-import.md)).

Admin and bulk runs live on the Services pages. Per-device purge is no job kind:
the ingestor's devscan reconcile remakes the cells.

### No recurring jobs

There is no `km_schedules` table and no pg_cron: the loader/pruner loops are
continuous and backfill/rebuild stay manual, until a real recurring need appears.

### Per-device processing consent (user-level axis)

The per-device data-processing legs and their defaults:

| Leg                   | Table it fills | Default | User-toggleable                                         |
| --------------------- | -------------- | ------- | ------------------------------------------------------- |
| pruner                | `km_pruned`    | **on**  | no; it IS the map (decided: no opt-out, see decision 0) |
| h3 ingestor (fuposta) | `km_h3_stats`  | **off** | opt-in, if `fuposta.opt_in_allowed`                     |

Consent is **h3-only**. The flag lives on `km_devices`:

```sql
-- on km_devices
h3_enabled  boolean NOT NULL DEFAULT false,
```

**Effective-processing rule** (worker-side filter, evaluated per run):

```
processed(device, svc) =
    settings[svc.enabled]
    AND (svc == pruner
         OR (settings[svc.opt_in_allowed] AND device.<svc>_enabled))
```

The ingestor restricts its device scope to opted-in devices; the
pruner processes all devices (its universe = every deviceid in
`km_positions`; `km_devices` is identity/consent metadata and does not gate
it in v1).

**Opt-out = purge.** Flipping a device's flag off must delete its derived rows,
not just stop extending them. As built for h3 this is NOT a per-device purge
job: the light-mode agg is device-blind (one device's contribution cannot be
subtracted), so the ingestor's devscan reconcile remakes the cells of a device
leaving the h3 set ([h3-light-heavy-mode](h3-light-heavy-mode.html)).

**Permission matrix:**

| Action                                       | User (device access via km_device_access)                       | Admin       |
| -------------------------------------------- | --------------------------------------------------------------- | ----------- |
| Opt own device in                            | yes, IF the service is enabled AND its `opt_in_allowed` is true | yes, always |
| Opt own device out (purges)                  | yes, IF the service's `opt_in_allowed` is true                  | yes, always |
| Enable/disable a service (`<svc>.enabled`)   | no                                                              | yes         |
| Allow/forbid opt-in (`<svc>.opt_in_allowed`) | no                                                              | yes         |
| Queue bulk jobs / settings                   | no                                                              | yes         |

Admin disabling a service or its opt-in gate does NOT auto-purge existing
opted-in data; processing merely stops (purge stays an explicit per-device
act). Toggles are audited (`device-processing-update`).

### km_workers: liveness (fixes silent-death visibility)

```sql
CREATE TABLE IF NOT EXISTS km_workers (
    name        text PRIMARY KEY,           -- 'loader', 'pruner', 'fuposta-ingestor'
    last_seen   timestamptz NOT NULL,
    version     text NOT NULL DEFAULT '',
    detail      jsonb NOT NULL DEFAULT '{}' -- {"cursor": 123456, "current_job": 7}
);
```

Workers upsert every loop tick. UI marks a worker dead when
`now() - last_seen > 3 × its tick interval`. This is the contract-level fix
for the `start.sh &` silent-ingestor-death class of failure.

---

## Pruner contract (first consumer)

Reads clean source positions (`km_positions`, `is_spike = false`, env
`KM_PRUNER_SOURCE_TABLE`; cursor in `km_pruner_state`) and writes `km_pruned`,
polling on its tick.
Each bead's `skipped_points` is the clean rows since the previous bead,
credited forward (`forward_credit`), and `skipped_idsum` the sum of their ids, so two
consecutive beads bound an exact count and id sum; `archive_gaps` (pruner.py) returns
both per gap, and `verify_archive` re-prunes every gap holding more clean rows than its
bead claims (a hole, a late upload, history loaded again), fewer with rows still
present, or as many with another id sum (late rows into a gap the cache already
dropped), from the data alone. Beads written before `skipped_idsum` existed keep NULL
and are checked by count. It also serves an in-process `/health`
(port `PRUNER_API_PORT`, default 5002; docker-network-only) alongside the `km_workers` heartbeat.

**`km_pruned` is a 1:1 VERBATIM copy of the kept source rows**, the pruner
only DECIDES which rows survive at which level, it never transforms a value.
The column set + types mirror the source (knots speed with **no** unit
conversion, source `fixtime` type, and **no** movement/kind flag; Traccar's
motion state is already in `attributes`), plus the two LOD tags. The algorithm
uses km/h internally for its speed gate only; the stored value is the raw
source value.

Besides what distance and the keepalive keep, the first and last fix of a stand stay
as movement (`t_log2` NULL; `stand_kmh`, `pruner_core.py`), so a short stop inside a
drive is in the archive. The following fix makes an edge only within `stand_next_s`
(300 s, what a band reads past its end), so banded and batch runs decide alike.

For a tracker with ignition the first fix after each change that holds
`ignition_hold_s` (60 s, the drives' `RESTART_S`; shorter is a restart or a
flickering line) stays too, so the archive says where a car was switched off and on.
It is added beside the two-state machine, which keeps the same rows as without it. A
row only this rule keeps has the finest `d_log2` and no `t_log2`, and stays out of
the distance chain: a map zoomed out gains no dot at a parking place. Rows pruned
before the rule keep what they have.

### Despike rules

The pruner reads already-clean rows (`is_spike = false`, fixtime below a ceiling
derived from `km_loader_state.despiked_fixtime`) and runs only the two-state
machine and LOD chains per band.

The filter only deletes, has no speed ceiling, and asks one question throughout: does
the device's own speed account for the way between two fixes? The passes are described in
`loader/despike.py`; what is decided about them:

| Rule                                                                                                                                                                      | Why it is like that                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| P0: an accuracy above 100 m drops a fix, unless its own speed bears out a step to a neighbour                                                                             | some phones claim 150 to 350 m on every fix of a train ride; without the exception the whole ride goes                                                 |
| P1: only a jump aside **and back** is dropped, single or a cached place sent again                                                                                        | network fixes of a ride say 0 km/h; dropped for their speed alone, real progress goes                                                                  |
| P2: an excursion with a median speed near 0 is drift only if it was not travelled                                                                                         | a short drive and the parking after it has a median of 0 and is a real drive                                                                           |
| P2: a jump over the edge of the stay drops a way out that came back, a jump further out does not                                                                          | receivers catch up with a car by a few dozen metres after a tunnel                                                                                     |
| P2: a way out still going after 900 s is judged without its jumps and without a step across a silence over 900 s: those count only as far as the own speed bears them out | a phone's place freezes and catches up by hundreds of metres in the middle of a walk; the first fix after a flight says nothing of the drive before it |
| P2: such a way out is real once its own speed took it more than 128 m, also when it has turned back since                                                                 | real walks of a quarter of an hour turn back; night drift of that shape stays with them (3 evenings in 235)                                            |

Left out, measured on the same labelled cases: dropping every short excursion that comes
back to the stay (it takes short errands with it), dropping runs of 0 km/h fixes by speed
alone (most lie along the way), carrying ignition or motion through the filter (what is
still lost of the cars' driving, 0.5 %, is short slow manoeuvres), a looser test for a way
home with a jump in it (it saves two walks that stay within 170 m and lets seven evenings of
night drift through). Not solved: moves of 120 to 150 m between two stays, whose jitter
outweighs the walk; and a night drift the phone smooths itself, with a matching speed and no
jump, looks like a short trip and stays. Over 180 days of real data such drift makes 0.5 to
0.9 % of the phones' drives and 0.1 % of their hexagons: not worth a rule that could cost
walks.

The open-excursion rule (commits never advance past an open excursion, bounded
by `DEFER_MAX_S`, 24 h) is the loader's, on its despiked frontier. The pruner
still defers its own 300 s for machine-state confidence, independent of despike.

### Pruner tables and indexes

DDL: `pruner/schema.sql` (`km_pruned`, `km_pruner_state`, `km_tiers`). Both
tables are keyed by `server_id` and `deviceid` (`km_pruned` also by `id`).
`km_pruned` holds `skipped_points` (input fixes each kept row stands for; the
loader's archive-gated reap depends on the check of them) and `skipped_idsum`
(the sum of those fixes' ids).

- `km_pruned_d7_i` (btree, `d_log2 >= 7`): one device without a map box. The
  Review track names its tiers (`d_log2 = ANY`), else the GiST index is taken.
- `km_pruned_fix_idx` (btree), `km_pruned_geom_idx` (GiST, all rows).
- Partial GiST indexes for some of the tiers; a tier without one is served
  by the next finer, the 8 m tier by `km_pruned_geom_idx`. `d5` and `d4` on
  `geom` alone (boxes of zoomed-in track patches); `d12_i`, `d10_i`, `d8_i`,
  `d7_i`, `d6_i` on `(geom, deviceid, fixtime)` with every other column a tile
  reads in `INCLUDE` (index-only scan).
- `autovacuum_vacuum_insert_scale_factor = 0.02` on `km_pruned`: index-only
  scans need all-visible pages. At 29 million rows a vacuum read 6 GB of GiST
  (20 s at autovacuum's pace) plus the new pages (4 s for 600,000 rows on a
  small copy).

### d_log2 / t_log2 semantics (binding)

Two columns keep the distance and time axes separate per point:

- `d_log2`: the coarsest tier whose chained **distance** decimation the
  point survives (subset chain: each tier decimates the next finer one,
  so a point at tier k exists at every finer tier).
- `t_log2`: the `log2_m` of the coarsest tier whose **time** cadence
  (`time_min`) the point satisfies as a dwell keepalive, same chained
  construction on the time axis; `NULL` when it serves no cadence (no sentinel
  values). It carries the _distance_ key because `log2(time_min)` repeats across
  five tiers and so cannot identify one (see
  [LOD tier ladder](lod-tier-ladder.html)).

Keyed by threshold, not rank: **15 = coarsest** (32768 m / 8192 min),
**3 = finest** (8 m / 64 min); both columns index the same `km_tiers` rows.
Tier membership is a range check, so the MVT query is:

```sql
-- tier(zoom) = finest log2_m whose min_zoom <= zoom (finest = LOWEST key),
-- resolved in JS (km_tiers cached for the process lifetime: a tier edit reaches
-- the tiles after a webservice restart) and INLINED as an integer literal; a partial
-- index only matches a literal, not a bind param.
WHERE (server_id, deviceid) IN :scope
  AND d_log2 >= <tier>            -- literal; matches km_pruned_geom_dN
  AND geom && :bbox
```

Zoom in → the tier key **falls** → the qualifying set grows → points fade IN,
never swap. **The `t_log2` axis is NOT OR-ed into the map query.** The
keepalive beads are a rounding-error fraction (~0.02% of rows) and at their
zoom levels are already covered by nearby movement points; OR-ing a second
column in defeats partial-index matching and forced a full-table scan (z7 over
full history: ~7 s → ~0.55 s once dropped). `t_log2`
is not used by the map; trip and Pulse queries read `t_log2 IS NULL` to tell
movement points from dwell beads.

`work_mem` is raised to **128 MB as a role default**
(`ALTER ROLE kalamaps_user SET work_mem='128MB'`), every `kalamaps_user`
connection inherits it, so ALL read paths benefit, not just the MVT query
(`kmQueryLong` sets `statement_timeout=30s` and no `work_mem` of its own, which
would cap the read path _below_ the role default). Dense mid-zoom tiles run a snap-to-grid dedup sort that
overflows the stock 4 MB and spills to disk; the worst case is the densest z14
tile over all history (~248k rows → ~42 MB sort), which now stays in RAM (the
1-year frontend default is ~8 MB). Sizing: ceiling ~42 MB, so 128 MB is ~3× /
roughly a decade of headroom; the RAM bound is the pool cap below, not
`max_connections`. GUC precedence: `ALTER ROLE` outranks
`ALTER SYSTEM`/postgresql.conf, so only `SET LOCAL` or
`ALTER ROLE … IN DATABASE` could override it. (It removes the spill, not the
per-row geometry cost; dense tiles stay geometry-bound.) The tile query thins by hash aggregate
without that sort. Persisted for fresh
volumes in `postgis/build/docker-entrypoint-initdb.d/05-role-config.sh` (runs
once on init: `ALTER ROLE "$POSTGRES_USER" SET work_mem='128MB'`); an existing
volume needs a manual `ALTER ROLE`. Rebuilding the postgis
image bakes the script in, but it only fires on an empty data dir.

The `kalamaps_db` pool is sized `max: 30`. This single shared pool is the
**multi-client concurrency cap** for the whole webservice, excess tile
requests queue rather than overwhelming Postgres, so it is also the multi-user
backstop. Sized for the load (~5 browsers each painting a ~15-tile
viewport ≈ 75 simultaneous requests): 30 slots ≈ 6 per browser; with
5 slots a single viewport queued into a 5 s staircase, with 30 the 75 requests
finish in ~1.8 s. The cap is bounded by
the cluster's connection budget (`max_connections=100`, ~3 reserved), NOT by RAM (30 × 128 MB work_mem ≈ 3.8 GB) and NOT directly
by core count; geometry-bound heavy tiles are CPU-bound past ~12 concurrent,
so the extra slots exist to keep light/empty tiles from queuing behind the
heavy ones, not to speed the heavy ones. Going higher only oversubscribes the
cores and erodes the budget other clients need.

The time-axis chain is the one piece without an experiment behind it.

### Value notes

The pruner keeps rows by position, so a dip or peak between two kept rows (an engine
start's 12 V sag) would vanish from the archive. A **note** keeps it: `km_pruned.att_compressed`
(`jsonb`) holds, on a kept row, the min/max extremes of the numeric attributes of the
dropped fixes that row's `skipped_points` counts, so the note covers exactly the same
rows as the claim (forward credit: the fixes since the previous kept row). No side store
of values and no extra full rows.

- **What is stored.** Per key, the stretch's min when strictly below the lowest value of
  the neighbours (the previous kept row and the host row, where they carry the key), the
  max when strictly above the highest; both when no neighbour carries it. Ties take the
  earliest fix. Values invalid at capture (`power` under 5 V, a 0 in `io389`/`io402`,
  `io390` outside litres x10) are skipped, as the readers skip them.
- **Excluded keys.** `distance` and the accelerometer axes get no note.
- **Categorical keys.** `event` and `alarm` are codes, not levels, and are never dropped:
  every distinct value among the dropped fixes that neither neighbour carries is stored
  at its earliest fix.
- **Encoding.** Flat, offsets in whole seconds before the host row, `ign` = the extreme
  fix's ignition (1/0/null): `"key<"` min, `"key>"` max, bare `"key"` when both are the
  same fix as `[value, seconds_before, ign]`; `"event="` / `"alarm="` as a list of such
  triples. Code and tests: `pruner/value_notes.py`, `pruner/tests/test_value_notes.py`.
- **Gap-close keep.** With notes on, the machine also keeps the last fix before a silence
  longer than `keepalive_sec` (`RobustConfig.gap_close_keep`). Otherwise the stretch runs
  across the silence and its extremes land on the first fix after it, at the wrong time.
- **Re-pruning.** Notes are rewritten with the row they belong to: a re-pruned gap
  (`repair_gap`, a newest-first backfill chunk) writes its beads with fresh notes, and
  `close_next` recomputes the note of the bead it re-credits together with its claim.
  Fixes after a span's last bead are the next bead's, in claim and note alike.
  `_move_credit` (old archives without an id sum) moves counts only and leaves notes.
- **Column guard.** `att_compressed` is declared in the `CREATE TABLE` in
  `pruner/schema.sql` only: no `ALTER TABLE`, no migration. The pruner checks once per
  process whether `km_pruned` has it (`_has_notes`). Without it, no notes and no gap-close
  keep: the output is what it was before notes existed. Enabling notes therefore means
  adding the column by hand (`ALTER TABLE km_pruned ADD COLUMN att_compressed jsonb`),
  restarting the pruner and running `pruner.backfill`, which fills it as far back as
  `km_positions` reaches.

### Size of the stored positions

`attributes` stays plain `text`, verbatim. It is most of a car tracker's row, yet nothing that
leaves readers as they are stores it in much less:

- PostgreSQL compresses a value only when its row passes about 2 kB. These rows do not, so
  `toast_tuple_target`, `STORAGE MAIN` and `lz4` change nothing.
- Compressing each value by itself (needs a function of our own) takes about 4 % off the two
  tables: a few hundred bytes of JSON repeat little. It slows the reads that cut into the text.
- Keys once per shape, values in the row, takes about 18 % off, but every reader goes through a
  view that rebuilds the text (the drive list's read 7 times slower) and every writer changes.
- A compressed type with a shared dictionary would take most of the text (about three quarters in
  a trial outside the database). Not built: a type of our own on the archive.

The space to win without touching data or readers is in the btree indexes
([deployment](../deployment.html#rebuilding-swollen-indexes)). `km_positions` needs both large
ones: `(server_id, deviceid, id)` for the dedup insert and the verdict updates,
`(server_id, deviceid, fixtime)` for windows and cursors; ids do not follow time. Reordering the
columns would gain nothing on `km_positions` and 2 bytes a row on `km_pruned`.

### Run loop (behavioral contract)

Every tick (`pruner.tick_seconds`, default 60):

1. **Heartbeat** `km_workers['pruner']` (`detail`: `tick_s`, `enabled`,
   `current_job`, busy-slice stats, `keepalive_s`, `holdback_s`).
2. **Snapshot** `pruner.%` settings + `km_tiers` once, never re-read mid-run
   (snapshot rule; keeps batch ≡ incremental). `pruner.enabled = false` →
   no incremental
   slice (jobs are still claimed).
3. **Claim** a `pruner.*` job if queued, else run the **incremental slice**:
   per device, read clean `km_positions` (`is_spike = false`, below the
   ceiling, which derives from `km_loader_state.despiked_fixtime`) for the band from the saved front (`last_fixtime` in
   `km_pruner_state`, not an id cursor) up to the commit ceiling, `min(now() −
300 s, despiked − 300 s of data)` (decision horizon; the undecided tail
   waits for the next tick), run two-state machine → both LOD chains, write.
   Idle escape: once `despiked` has not moved for `KM_PRUNER_IDLE_S` (900 s)
   the stream has ended and the ceiling is the newest clean row itself,
   included (one microsecond past its fixtime, the band being half-open); new
   data re-opens the last 300 s below the front.
   After the band the device's archive check runs (`verify_archive`).
4. **Write per device-band**: reprocess a band with backward
   `LOOKBACK` context and forward context up to now, but **commit only points
   older than the 300 s horizon** (the loader has already resolved spikes up to
   `despiked_id`), the committed band **delete-and-replaced** (DELETE the band,
   INSERT the kept source rows **verbatim** + d/t_log2) in one transaction, so
   a re-run never orphans rows. This is stable and deterministic-given-the-
   window, but **not yet strictly O(new) / batch ≡ incremental** for the LOD
   chain; persisting the machine state would close that.

Late arrivals (rows landing with fixtimes behind the archive's front, a
backlog or a tracker's log uploaded afterwards): nothing is skipped or counted.
The incremental run only moves the front forward; the **archive check**
(`verify_archive`) finds late rows from the data and re-prunes them. Each bead
claims the clean rows since the previous bead (count and id sum), and a gap
whose cached rows differ from its claim is re-pruned: consecutive such gaps as
one span, plus a tail past the last bead that no run processed. The newest
window, where late uploads land, is checked every 10 min
(`KM_PRUNER_VERIFY_RECENT_S`); the whole archive, oldest first in 14-day
windows, once a day (`KM_PRUNER_VERIFY_EVERY_S`). Both read every gap's rows.
Comparing only a window's totals of claims and rows was rejected, as two faults
that cancel leave them equal; so were per-day marks of what is unchanged, which
save little database time for a second state on the archive's guard. A gap whose
rows the cache has already dropped is left alone; late rows into a gap that lost some of its
rows are caught by the id sum. While the loader is still sweeping rows in
below the archive's newest bead (`backfill_at < last_fixtime`, a Traccar
device whose coverage was widened and is swept again from its floor), both
checks wait: a gap at the sweep front holds only part of its rows, and
re-pruning it would rewrite the archive from them. A completed pass also tells the
loader what is archived (`verified_to`, `verified_since`), which gates its
deletion. A `pruner.backfill` prunes a span again deterministically.

Algorithm constants (`confirm_k`, `persist_sec = 300`, `exit_budget_m`,
`settle_sec`, frozen-ref/sustained-speed/confident-calm flags, and the loader's
`DespikeConfig` thresholds except those below) are **code, not settings**, validated
on recorded data; changing them silently would desynchronize archive eras. Five despike thresholds are
`loader.*` settings. Changing one has the same effect in the open: positions checked
under different values stand side by side until the job `loader.recheck` has checked the
stored ones again, and positions whose raw rows are gone keep their verdict for good. Era
marker, 2026-12-12: the settle test's window now starts at the newest fix at
or before `settle_sec` back (it used to drop every fix older, so only a fix
exactly 60 s back could settle); rows pruned before that date and not rebuilt
come from the old test. Era marker, 2026-12-28: the despike judges by the device's own
speed (P0's exception, P1 aside and back, travelled excursions kept); `is_spike` set
earlier comes from the rules before it, which dropped short drives followed by parking
and rides with a poor accuracy. The runtime-tunable surface is `km_tiers` plus the
`loader.*`/`pruner.*` keys; a tier change is semantics-changing under the
mixed-era rule and needs `pruner.backfill` for uniform output.

Neither loader nor pruner has a data API (each serves only `/health`: loader `LOADER_API_PORT` 5003, pruner 5002): the loader's product is
`km_positions`, the pruner's is `km_pruned`, both read directly. Continuous
ticks do NOT create `km_jobs` rows (a row per tick is noise); tick stats land
in the heartbeat `detail`. Data freshness = loader tick + decision horizon
(300 s) + pruner tick, a faster tick cannot beat the horizon, which is why
there is no "realtime" knob.

---

### km_h3_jumps: the passes through tunnels

| column                   | type         | holds                                      |
| ------------------------ | ------------ | ------------------------------------------ |
| `server_id`, `device_id` | text, bigint | the device; part of the key                |
| `t`                      | timestamp    | the entry fix (naive UTC); part of the key |
| `cell`                   | bigint       | res-12 cell of the exit fix; the one index |
| `from_cell`              | bigint       | res-12 cell of the entry fix               |
| `seconds`, `metres`      | float8       | from entry to exit                         |

Writer: fuposta, `km_h3_jumps_set` alone, with each ingest chunk, a recomputed
hour and a rules merge; `km_h3_drop` and `fuposta.rebuild` remove the rows.
Readers: [Jumps](../dataflow.html#jumps-through-tunnels).

---

## HTTP face (settings UI ↔ webservice)

Conventions: **authorization is rights-based, never path-based**; there is no
admin URL namespace; each endpoint enforces its own
requirement in code (the control-plane endpoints below require
`locals.user.isAdmin`, else 403; device processing requires device access).
JSON bodies; errors `{ "error": "<message>" }` with 4xx/5xx; every mutation
goes through the existing `audit()` (`setting-update`, `setting-revert`,
`tiers-update`, `job-create`, `job-cancel`,
`device-processing-update`). No version prefix: this is an internal API
deployed atomically with its only client (unlike `/api/v1/mvt`).

**No OpenAPI spec**: not enough API surface; one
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
| `DELETE /api/settings/{key}` | n/a                   | `204`                                                                         | revert to code default                                               |

```ts
interface SettingSchema {
  key: string; // 'pruner.enabled'
  type: "boolean" | "number" | "string" | "enum" | "object";
  default: unknown; // mirror of the consumer-code default, for display
  enum?: string[];
  min?: number;
  max?: number;
  unit?: string; // shown beside a number
  group?: string; // heading on the settings page
  label: string; // plain name shown on the settings pages
  help: string; // one plain line
  description: string; // technical description
  consumer: string; // 'loader' | 'pruner' | 'fuposta' | 'webservice'
}
```

The registry is one TS module in the webservice (validation lives where the
API lives); the consuming worker holds the actual default. **Adding a setting
= one registry entry + one worker default.** The UI needs no change; that is
the extension path for "settings which might arise".

### Tiers

| Method/Path      | Req                                                             | Resp                                                |
| ---------------- | --------------------------------------------------------------- | --------------------------------------------------- |
| `GET /api/tiers` | n/a (admin only)                                                | `{ tiers: [{log2M, distanceM, timeMin, minZoom}] }` |
| `PUT /api/tiers` | full array (replace-all, validated: unique lod/zoom, monotonic) | `200` same shape                                    |

Replace-all keeps the pyramid consistent, no per-row PATCH.

### Jobs

| Method/Path                  | Req                                  | Resp                                                                                                         |
| ---------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `GET /api/jobs`              | `?kind=&status=&limit=50`            | `{ jobs: [Job] }` newest first                                                                               |
| `POST /api/jobs`             | `{ "kind": "...", "params": {...} }` | `201 { job: Job }`; 400 unknown kind; 409 if the same kind and params is already queued/running (no pile-up) |
| `GET /api/jobs/{id}`         | n/a                                  | `{ job: Job }`: UI polls this for progress                                                                   |
| `POST /api/jobs/{id}/cancel` | n/a                                  | `200`; only from queued/running; cooperative                                                                 |

A scripted cookie-authenticated write (POST, PUT, PATCH, DELETE) must send
`Content-Type: application/json` or an `Origin` equal to the host it addresses; the
CSRF guard answers 403 to anything else, including a bodiless `POST .../cancel`
from `curl` with a session cookie. Browsers send `Origin` on every such request.
A `Bearer` token skips the check.

```ts
interface Job {
  id: number;
  kind: string;
  params: Record<string, unknown>;
  status:
    | "queued"
    | "running"
    | "done"
    | "succeeded" // what fuposta.rebuild writes (ingestor); a done-state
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

### Device processing

| Method/Path                        | Req                               | Resp                                     | Auth                                                                                                                                              |
| ---------------------------------- | --------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/devices/{id}/processing` | `?server=<serverId>`              | `{ h3: bool, optInAllowed: {h3: bool} }` | device access required                                                                                                                            |
| `PUT /api/devices/{id}/processing` | `{ "serverId": str, "h3": bool }` | `200` same shape                         | device access; any change needs `fuposta.opt_in_allowed` (admins bypass), in either direction; the ingestor's devscan reconcile handles the purge |

UI home: the user-side device view (not the admin /settings area). Any user
with access to a device may toggle it (multi-user grants: last write wins,
audited).

### Status (read-only)

| Method/Path                | Resp                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/status/health`   | `{ status: "ok"\|"degraded", db: {kalamapsDb}, workers: {alive, dead}, jobs: {running, queued, failedRecent} }`: one aggregated system-health read                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `GET /api/status/workers`  | `{ workers: [{name, lastSeen, alive, version, detail}] }` from km_workers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `GET /api/status/tables`   | `{ tables: [{name, rows, latestFixtime, written}] }`: `km_positions` + `km_pruned` + `km_h3_agg` freshness (`status.ts:KM_HEALTH_TABLES`; `km_h3_agg` not `km_h3_stats`, since the heavy-only fine head reads empty in light mode)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `GET /api/status/pipeline` | `{ workers, tables, connections: {working, failing}, phones, h3, devices: {enabled, withData, loaderDone, prunerDone, loadedFrac, prunedFrac, h3Enabled, h3Behind} }`: one read for the pipeline panel of the settings pages (`status.ts:pipelineStatus`), counts only. Each stage counts as done once it is within its lag limit of its input, from what the services report in their heartbeats (`stageLag.ts`, two runs of slack each): a device is loaded within one device poll (`DEVICE_POLL_MS`) plus two loader runs of its target, `km_devices.last_fixtime`, which is Traccar's `lastUpdate` and can be later than the last fix; pruned once the loader is done and either `km_positions` holds no clean or undespiked row past the pruner's front or that front is within the pruner's hold-back plus two runs of the loader's; `h3Behind` once the ingest lags the device's newest pruned bead by more than two ingestor runs. A limit a service does not report counts as 0. The panel's Newest rows use the same limits, except the pruner's: a device standing still keeps a point only every keepalive, so the age of its newest kept point is no lag, and the row shows the age plain and warns only with the count of loaded devices whose `prunerDone` is false (the processed front, `km_pruner_state.state->>'last_fixtime'`, trails the loader's). A Traccar device whose archive (`km_pruned`) holds rows inside its coverage below its oldest raw row (`km_positions`) is not loaded, whatever the loader cursor says; its loaded fraction runs from that oldest raw row (two `LIMIT 1` / `EXISTS` probes on `(server_id, deviceid, fixtime)`). `tables[].written` is the table's write counter from `pg_stat_user_tables`; the panel derives the write rate from two reads. |
| `GET /api/status/progress` | per-device backfill progress (`status.ts:backfillProgress`): floor/target/loader-front/pruner-front per device, scoped to the caller's granted devices, the UI progress bars                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `GET /api/status/config`   | `{ env: [{key, value, redacted}] }`: env-class display; `SECRET`/`PASSWORD`/`TOKEN`/`KEY` values masked. Admin only; read-only by contract (class 1).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `GET /api/storage`         | Admin only. `{ dbBytes, core[], other[], coreBytes, otherBytes, disk }` for Settings > System > Storage: one `pg_class` catalog query (sizes, `reltuples` row estimates, no COUNT), `statfs('/')` for the host disk. Core = the tables the schema files create (`CORE_TABLES`, drift-tested against them); everything else is scratch and listed apart.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

## Decisions

0. **Pruner opt-out, DECIDED: none** (D-PO;
   likely permanent). The pruner is default-on and has no per-device opt-out,
   admin or otherwise: the pruner IS the map, and an opt-out would delete from
   the precious `km_pruned` archive with no foreseen legitimate case.
   Reinforced by the coverage-shrink decision (`loader-control-plane.md`
   retention): `km_pruned` is never auto-purged; dropping the archive is always
   an explicit reprune, never a side effect of opt-out or coverage change.
   **One exception** (admin device deletion, decided: "export, then
   delete all"): `DELETE /api/devices/[id]` deletes ONE named device's rows,
   `km_pruned` included. Still an explicit per-device admin action, never
   automatic. The delete is two-phase: the webservice's short transaction writes a
   `km_deleted_devices` marker (`purged_at` NULL) and removes the registry row,
   grants and tokens; the loader's `reconcile_deleted` then purges the device's
   `km_positions` / `km_pruned` rows in capped batches, one commit per tick, and
   stamps `purged_at` when
   both are empty. Undo waits for the stamp. Semantics and why:
   [identity-and-access.md](identity-and-access.html).
1. **Verbatim chain.** The loader keeps source units, **speed in knots**,
   **fixtime naive UTC**; `geom` from lon/lat is the only thing computed at the
   door. `km_pruned` is a 1:1 copy of the `is_spike = false` rows, so the chain
   `km_positions → km_pruned → consumers` holds and the map colour scale stays
   calibrated. (The despike uses km/h internally; the stored value stays knots.)
2. **`km_positions` column set is frozen** to the consumers' union
   (`loader/schema.sql`): `lon`/`lat` (float8, **no geom**; geom is built at the
   pruner copy), `speed`, `course`, `altitude`, `accuracy` (despike P0),
   `attributes`, `is_spike`, `ingested_at`. Indexes: pkey + fix_idx + pending_idx.
3. **KalaMaps is NOT a full Traccar copy (by design).** The durability
   model, in order of record: (1) **Traccar upstream is the raw archive of record**; it
   holds full-fidelity raw history (a Traccar without cleanup config keeps
   it forever; KalaMaps assumes upstream retains raw);
   (2) **`km_pruned` is KalaMaps's durable derived archive** (never auto-dropped; only
   the admin per-device delete of decision 0 removes it),
   but its historical DEPTH = the deepest coverage the
   device was EVER set to. It is a full-history backup ONLY where **coverage=full** ran
   at least once; under windowed-only coverage it holds just the accumulated window
   (no deep past; that history was never fetched). So `km_pruned` is what backups
   protect, but 'full backup' requires coverage=full; (3) **`km_positions`
   is a coverage-windowed buffer**, refetchable from Traccar only within the
   upstream's own retention. Reap is
   archive-gated (`trim_windows` + opt-in `retention()`, both via `reap_below`, deleting only
   below what a completed archive check confirmed: `verified_to` / `verified_since`), and the windowed reap keeps a TRAILING
   raw buffer past the window edge (`LOADER_TRIM_TRAIL_DAYS`, default 7 d, `TRIM_TRAIL`
   in `loader/loader.py`), so the live edge always has recent raw. **Backup rule:**
   dump `km_positions` + `km_pruned` + all state/config tables; exclude ONLY `km_h3_*`
   (`EXCLUDE_PATTERN="km_h3%"`, rebuildable from km_pruned). `km_positions` is kept
   because Traccar is not part of the backup topology; history beyond the upstream's
   own retention has no re-pull source. End-to-end model: `pipeline-lifecycle.md`.
4. **Loader's Traccar credential**: an admin-scope service token, stored in
   `km_connections.service_token`.
5. Job retention: `km_jobs` grows append-only, with no cleanup; a `done/failed
older than N days` cleanup job is the fallback once volumes warrant it.
