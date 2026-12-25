---
title: Architecture & Pruner Plan
parent: Design
nav_order: 1
---

# KalaMaps data architecture & pruner-service plan

> **Status:** foundation BUILT (loader/pruner/fuposta/webservice). This is the decision record, principles + the shape they chose. Current wiring: [contracts](contracts.html) + [Loader & Control Plane](loader-control-plane.html).

Productionizes the pruner prototype — the algorithm lives in `pruner/pruner_core.py`
and its behaviour is pinned by `pruner/tests/` — and consolidates the
derived-data DBs. Goal: a **points-only visual overview of travel patterns**,
replacing the legacy plpgsql pruner and its 9 LOD tables.

## Decided principles

1. **Split services on runtime profile, not on concern.** With one host and one
   Postgres, the textbook microservice wins (scale-out, team/polyglot
   independence) don't apply. Split only when dependency tree, cadence, or
   criticality genuinely differ. Concern-only splits = a distributed monolith
   (all the cost, little benefit). Target the _fewest_ services that respect real
   boundaries (~3 workers).
2. **One KalaMaps DB, mixed contents.** All KM-owned data (user management,
   pruner archive, analytics, h3 stats) lives in `kalamaps_db` (the earlier
   database is no longer touched by any KM service). The
   database is **never dropped as a whole**, and nothing in it is `DROP`ed:
   `km_pruned` is the archival record once `km_positions` is a rolling window
   (Traccar still holds full history, but no KM service reads it → `km_pruned`
   is not regenerable in-place); only individually regenerable tables (h3 stats)
   get refreshed in place via **`TRUNCATE` + recompute** (keeps the table,
   indexes, grants, FKs).
3. **Regenerable vs precious is a per-table property, not a DB boundary.** It
   decides which tables may be `TRUNCATE`d + recomputed (h3 stats) and which must
   be backed up and never truncated (users, settings, pruned archive, hand-set
   device meta), but everything sits in one DB. An earlier draft fenced precious
   data into a separate `kalamaps_app_db`; **dropped** because the
   premise collapsed (pruned tables can't be truncated + recomputed: they're the
   archive; h3 stats is the only regenerable family; trackintel output is too
   small to matter) and Postgres can't FK/join across DBs
   (`km_jobs.requested_by → km_users.id`). See the user-management build
   (commit `b0efb25`).
4. **Don't pretend shared-DB services are independent.** Every worker touches the
   same Postgres instance; keep boundaries pragmatic, not dogmatic (no artificial
   "no shared tables" rule).
5. **`traccar_db` stays upstream-clean.** KM-specific tables leave it for
   `kalamaps_db` so traccar_db matches stock Traccar.
6. **One worker format, so packaging stays fluid.** Every Python
   worker is built the same way: importable core exposing `run_once()` /
   `run_forever()` (ingestor.py loop skeleton: cursor/watermark, chunked,
   sleep-on-empty, SIGTERM-graceful), thin entrypoint, own dir with
   Dockerfile + requirements.txt, config from env only (`KM_*`), one process
   per container with `restart: unless-stopped` as supervisor (no `cmd &`
   stacking), idempotent bootstrap of only its own `kalamaps_db` tables
   (columns added only when the catalog lacks them, under a lock timeout),
   reads of another service's tables only inside the retrying loop or behind
   a wait for that table (on a fresh volume the services start together, so
   another's tables may not exist yet), run/status into `km_jobs`. Containers are process supervision on one host,
   not microservices; uniform format keeps merge (fuposta + trip analytics later) and
   split both ten-line compose changes.

## Services (webservice + 4 workers around the shared Postgres)

| Service                            | Profile                                                                       | Why its own boundary                                                                                                                                                                                                 |
| ---------------------------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `webservice` (SvelteKit, existing) | UI + MVT tiles + settings/control plane                                       | user-facing front; the only door to worker data APIs                                                                                                                                                                 |
| **`kalamaps_loader` (NEW)**        | light deps, **continuous**, all-device, **map-critical**                      | the only Traccar client: pulls positions via the REST API into `km_positions`; every consumer comes off `km_positions` / `km_pruned`, never `traccar_db` (principle 5 made total)                                                                        |
| **`kalamaps_pruner` (NEW)**        | light deps, **continuous**, all-device, **map-critical**                      | clears the split bar on every axis: tiny image (psycopg2/shapely/h3) vs heavy analytics; continuous vs on-demand; daily-use map vs experiment. Blast-radius isolation = an analytics experiment can't break the map. |
| `fuposta` (existing)               | continuous h3 ingestor + read-only prediction/viz API (:5000)                 | existing boundary; correctly fronted by webservice proxies                                                                                                                                                           |
| `trip analytics`                   | heavy deps (trackintel/scipy/matplotlib), on-demand, per-device, experimental | own runtime profile: **side branch, not wired**                                                                                                                                        |

Note: trip analytics is a side branch, not wired in; if it returns it shares
fuposta's profile (heavy, on-demand, regenerable analytics), and the uniform
worker format (principle 6) keeps a merge a ten-line compose change. The same
goes for **`loader` + `pruner`** (both light, continuous, map-critical):
one-container packaging stays a ten-line change.

## Databases

| DB                       | Owner    | Nature                             | Notes                                                                                                                                                                                                                                             |
| ------------------------ | -------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `traccar_db`             | Traccar  | upstream origin                    | stock schema; Traccar's own DB. **No KM service reads it**: the loader pulls positions via the REST API, not SQL. KM tables have moved OUT to `kalamaps_db`.                                                                                                                                                                          |
| **`kalamaps_db` (NEW)**  | KalaMaps | **mixed (precious + regenerable)** | all KM-owned data: user mgmt (built, `km_users`/`km_sessions`/`km_device_access`/`km_audit`), pruner archive, analytics, h3 stats. Never dropped whole; regenerable tables (h3 stats) refreshed by `TRUNCATE` + recompute. Env override `KM_DB`. |
| `trackintel_research_db` | prototype  | sandbox                            | **RETIRES** into `kalamaps_db` (the name was a scratch DB of an earlier prototype, never a keeper). Parked with the side branch.                                                                                                          |

### `kalamaps_db` tables

The authoritative table roster (owners, roles: the lean set) lives in
[Loader & Control Plane](loader-control-plane.html); DDL + semantics in the
[service contracts](contracts.html). Two decisions recorded here survive:

- **app leg shipped first (commit `b0efb25`)**: `km_users` / `km_sessions` /
  `km_device_access` / `km_audit`, KalaMaps-owned identity; Traccar is an
  optional login provider, not required.
- **analytics leg keeps native trackintel names** (`staypoints` / `triplegs` /
  `locations` / `trips`, library IO depends on them); `km_` prefix only for
  KM-specific tables. Side branch, returns with it.

## Data flow

```
Traccar REST API ─▶ kalamaps_loader ─▶ km_positions (raw copy, coverage-windowed buffer)
                                          └─▶ kalamaps_pruner ─▶ km_pruned ─┬─▶ MVT map (d_log2 ≥ zoom→tier)
                                                                            ├─▶ h3 ingestor (fuposta) ─▶ km_h3_agg (+ km_h3_stats heavy)
                                                                            └─▶ trip analytics (side branch, not wired) ─▶ staypoints/triplegs/…
```

Ingestion decision (supersedes "API-pull is orthogonal, not
required for v1" and the standalone decoupling evaluation): **one loader is
the only Traccar client**, pulling via the REST API, no KM service touches
`traccar_db` anymore (principle 5 made total). Consumers request ranges via
`loader.fetch` jobs and ingest from `km_positions` on the job's `done` ("data
available, go ahead"). Rationale and protocol: the
[service contracts](contracts.html).

## The pruner algorithm (validated)

- **Despike**: built, then **relocated to the loader**
  (was a pruner pre-pass). It runs once at ingest and flags
  `is_spike` on `km_positions`, so pruner, h3, and trip analytics all read clean data;
  the pruner no longer despikes (it reads `is_spike = false`). Algorithm
  unchanged (P0 accuracy ceiling, P1 speed disagreement, P2 dwell-excursion
  bracket, **no speed ceiling**; planes are legit). `km_spikes` stays unbuilt
  (flag-in-place, not a separate audit table). See the loader contract.
- **Two-state machine**: MOVING → seeded-dither decimation; STOPPED →
  frozen-ref exit (300 s window), sustained-speed confirm, confident-calm reset,
  unconditional keepalive bead. Retroactive onset flush → M1 = 0. MOVING has no
  keepalive; it returns to STOPPED through the settle test only: `settle_sec`
  (60 s) of history, from the newest fix at or before 60 s back to the current
  one, all within `min_scatter_m` (8 m) of its median. Any fix spacing settles
  (hourly fixes of a parked tracker, 1.3 s phone fixes); movement slower than
  about 16 m per 60 s settles too. Both states keep the edges of a
  stand (a fix under `stand_kmh`, 1 km/h, beside one at or over it) as movement:
  a car at a light does not move, so distance alone keeps no standing fix. In
  STOPPED they are kept only once a start is confirmed, so parked noise adds no rows.
- **Chained nested LOD levels**: each tier decimates the tier below →
  subset property (coarse ⊆ fine) → zoom fades points, never swaps. One table
  (`km_pruned`) + the two `d_log2`/`t_log2` axes, not 9 tables.
- **Seeded dither**: pick seeded from the anchor point id → breaks the
  point-render aliasing fixed-distance causes, stays deterministic + path-
  independent.
- **Persistent cursor + decision horizon**: classify only rows older than
  now−300 s; tail waits for next run → **O(new) per run** and **batch ≡
  incremental** (kills the legacy O(history) cost and path-dependence).

## Rollout (non-destructive)

1. Create `kalamaps_db` + schema. **DB likely already exists**: the webservice
   bootstraps it for the app leg (`kalamapsDb.ts`: `CREATE DATABASE` when absent +
   idempotent `CREATE TABLE IF NOT EXISTS`). The pruner service follows the same
   idempotent pattern and coexists; it owns only its
   own tables, never drops the DB.
2. `kalamaps_loader` lands `km_positions`; `kalamaps_pruner` builds `km_pruned`.
   **DONE**: both services are built; `km_pruned` (one table + `d_log2`/`t_log2`,
   with the zoom→tier ladder in `km_tiers`) replaced the 9 legacy distance×time LOD
   tables, which are gone.
3. Validate: visual compare at overview zoom (the real acceptance test for the
   points-only goal) + assert batch ≡ incremental.
4. MVT endpoint repoints: `config.ts` zoom→table becomes zoom→`d_log2` on
   `km_pruned`. **DONE**; `km_pruned` is the tile source (the
   `KM_MVT_SOURCE=legacy` revert toggle has since been removed; MVT reads
   `km_pruned` only); level + snap tolerance from `km_tiers`.
5. Analytics `RES_DSN`/`SOURCE_TABLE` → `kalamaps_db`; migrate sandbox tables
   (drop experimental ones, don't lift-and-shift); retire
   `trackintel_research_db`. **Parked**: trip analytics is a side branch, not
   wired in.
6. Retire the 9 LOD tables + the legacy plpgsql pruner's pg_cron jobs; move
   `kalaMaps_h3_Stats` → `km_h3_stats`. **DONE**: there is no pg_cron in this
   stack; the LOD tables are gone and h3 lives in `km_h3_stats`. No recurring-job
   machinery replaced it: `km_schedules` was designed but never built (YAGNI);
   the loader/pruner loops are continuous.
7. Later: fuposta + trip analytics merge; moot while it stays a side branch. (User
   management is already built into `kalamaps_db`, commit `b0efb25`, on branch
   `feat/user-management`, not deferred.)

## Superseded drafts

The [service contracts](contracts.html) (control + data plane in one doc:
ownership map, DDL, loader demand protocol, d/t_log2 semantics; coordination is
poll-only, the LISTEN/NOTIFY design was never built) supersede the
`points_schema.sql` draft and the standalone decoupling
evaluation. The workspace/next-steps notes that stood here are all
either done or parked with the side branch.
