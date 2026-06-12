---
title: Architecture & Pruner Plan
parent: Design
nav_order: 1
---

# KalaMaps data architecture & pruner-service plan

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
2. **One KalaMaps DB, mixed contents (like `traccar_db`).** All KM-owned data —
   user management, pruner archive, analytics, h3 stats — lives in `kalamaps_db`.
   The database is **never dropped as a whole**, and nothing in it is `DROP`ed:
   the pruned tables are the archival record once `km_tc_pos` is a rolling window
   (`tc_positions` no longer holds full history → not regenerable); only
   individually regenerable tables (h3 stats) get refreshed in place via
   **`TRUNCATE` + recompute** (keeps the table, indexes, grants, FKs).
3. **Regenerable vs precious is a per-table property, not a DB boundary.** It
   decides which tables may be `TRUNCATE`d + recomputed (h3 stats) and which must
   be backed up and never truncated (users, settings, pruned archive, hand-set
   device meta) — but everything sits in one DB. An earlier draft fenced precious
   data into a separate `kalamaps_app_db`; **dropped** because the
   premise collapsed (pruned tables can't be truncated + recomputed — they're the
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
   stacking), idempotent bootstrap of only its own `kalamaps_db` tables,
   run/status into `km_jobs`. Containers are process supervision on one host,
   not microservices — uniform format keeps merge (the analytics worker later) and
   split both ten-line compose changes.

## Services (webservice + 3 workers around the shared Postgres)

| Service                            | Profile                                                                       | Why its own boundary                                                                                                                                                                                                 |
| ---------------------------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `webservice` (SvelteKit, existing) | UI + MVT tiles + settings/control plane                                       | user-facing front; the only door to worker data APIs                                                                                                                                                                 |
| **`kalamaps_pruner` (NEW)**        | light deps, **continuous**, all-device, **map-critical**                      | clears the split bar on every axis: tiny image (psycopg2/shapely/h3) vs heavy analytics; continuous vs on-demand; daily-use map vs experiment. Blast-radius isolation = an analytics experiment can't break the map. |
| `fuposta` (existing)               | continuous h3 ingestor + read-only prediction/viz API (:5000)                 | existing boundary; correctly fronted by webservice proxies                                                                                                                                                           |
| analytics worker (existing)   | heavy deps (trackintel/scipy/matplotlib), on-demand, per-device, experimental | own runtime profile                                                                                                                                                                                                  |

Note: **`fuposta` and the analytics worker are the same profile** (both heavy, on-demand,
regenerable analytics). Splitting them was one past the line; candidate to merge
into a single analytics worker later — not forced now.

## Databases

| DB                       | Owner    | Nature                             | Notes                                                                                                                                                                                                                                             |
| ------------------------ | -------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `traccar_db`             | Traccar  | source                             | stock schema; `tc_positions` is the source of truth. KM tables move OUT.                                                                                                                                                                          |
| **`kalamaps_db` (NEW)**  | KalaMaps | **mixed (precious + regenerable)** | all KM-owned data: user mgmt (built — `km_users`/`km_sessions`/`km_device_access`/`km_audit`), pruner archive, analytics, h3 stats. Never dropped whole; regenerable tables (h3 stats) refreshed by `TRUNCATE` + recompute. Env override `KM_DB`. |
| `trackintel_research_db` | analytics | sandbox                            | **RETIRES** into `kalamaps_db` (the name was the analytics worker's "what can I do" sandbox DB, never a keeper).                                                                                                                                               |

### `kalamaps_db` tables

- **app leg (precious — BUILT, commit `b0efb25`)**: `km_users`, `km_sessions`
  (sha256 token hashes, sliding expiry), `km_device_access` (per-user device
  grants), `km_audit` (append-only auth/admin log). KalaMaps-owned identity;
  Traccar is an optional login provider, not required.
- **pruner leg**: `km_positions` (id, deviceid, fixtime, geom, speed, **lod_level**,
  kind) — regenerable from `tc_positions` only while it keeps full history;
  **archival/precious once `km_tc_pos` rolls** — plus `km_pruner_state`
  (per-device cursor + jsonb machine state). `km_spikes` (despike audit — flag,
  don't delete) defers with the despike pass. DDL + semantics: see the
  [pruner contract](pruner-contract.html).
- **analytics leg**: `staypoints` / `triplegs` / `locations` / `trips` / features
  — **keep native trackintel names** (library IO depends on them);
  `km_` prefix only for KM-specific tables.
- **routing leg**: `km_h3_stats` (fuposta's `kalaMaps_h3_Stats` consolidates in —
  decided, not open).
- **shared/config**: `km_tiers` (zoom→lod_level + (D,T) per tier; today static in
  `config.ts`, needs a rebuild to change → as a table it's runtime-tunable),
  `km_jobs` (unified run/status for pruner runs + analytics recalcs → admin UI),
  `km_dwell_descriptors` (parametric dwell / film-noise, viz-only),
  `km_devices` (**BUILT** basic form: device_id/name/disabled/source,
  imported from Traccar on OIDC login — KM device metadata vs Traccar's
  tc_devices; hand-set zones are precious and still to be added).

## Data flow

```
                         ┌─▶ kalamaps_pruner (cron, continuous, all devices)
traccar_db.tc_positions ─┤        └─▶ kalamaps_db.km_positions ─┬─▶ MVT map (lod_level >= zoom→level)
   (or Traccar REST API) │                                   └─▶ analytics (reads km_positions)
                         └─▶ analytics worker (on-demand) ─────▶ kalamaps_db.staypoints/triplegs/...
```

Ingestion note: **pull-from-Traccar-API vs read-`tc_positions`-directly is
orthogonal** to the service boundary. The API-pull (decouple from Traccar's
internal schema, matching principle 5) is the direction; either service can do
it. Not required for v1.

## The pruner algorithm (validated)

- **Despike pre-pass** — **deferred 2026-06-12**: the robust
  pruner's persistence test + capped exit reserve already reject quick-return
  spikes (the common case); only a self-consistent fast excursion slips
  through, accepted until field evidence says otherwise. The despike design
  (two-family: kinematic out-and-back + Doppler disagreement, spatial robust
  stationary bracket, **no speed ceiling** — planes are legit) and `km_spikes`
  stay on the shelf for when it's picked back up.
- **Two-state machine**: MOVING → seeded-dither decimation; STOPPED →
  frozen-ref exit (300 s window), sustained-speed confirm, confident-calm reset,
  unconditional keepalive bead. Retroactive onset flush → M1 = 0.
- **Chained nested LOD levels**: each tier decimates the tier below →
  subset property (coarse ⊆ fine) → zoom fades points, never swaps. One table +
  `lod_level`, not 9 tables.
- **Seeded dither**: pick seeded from the anchor point id → breaks the
  point-render aliasing fixed-distance causes, stays deterministic + path-
  independent.
- **Persistent cursor + decision horizon**: classify only rows older than
  now−300 s; tail waits for next run → **O(new) per run** and **batch ≡
  incremental** (kills the legacy O(history) cost and path-dependence).

## Open questions (answer before the pruner service ships)

- **Retention/buffer in `km_positions`**: a ~1-year buffer is under
  consideration — but the exact mechanics are undecided for (a) how ALL
  history, older than any buffer, reliably reaches the pruned LODs, and
  (b) what happens when a device is dropped and later re-enabled
  (purge → re-opt-in → rebuild path). These flows must be boringly stable
  before retention is enforced anywhere.

## Rollout (non-destructive)

1. Create `kalamaps_db` + schema. **DB likely already exists** — the webservice
   bootstraps it for the app leg (`appDb.ts`: `CREATE DATABASE IF NOT EXISTS` +
   idempotent `CREATE TABLE IF NOT EXISTS`). The pruner service follows the same
   idempotent pattern and coexists; it owns only its
   own tables, never drops the DB.
2. `kalamaps_pruner` service builds `km_positions` **alongside** the 9 legacy LOD
   tables (both live).
3. Validate: visual compare at overview zoom (the real acceptance test for the
   points-only goal) + assert batch ≡ incremental.
4. MVT endpoint repoints: `config.ts` zoom→table becomes zoom→`lod_level` on
   `km_positions`, behind a flag; flip.
5. Analytics `RES_DSN`/`SOURCE_TABLE` → `kalamaps_db`; migrate sandbox tables
   (drop experimental ones, don't lift-and-shift); retire
   the earlier research database.
6. Retire the 9 LOD tables + their pg_cron jobs
   (`postgis/.../30-setup-cron-jobs.sql`); move `kalaMaps_h3_Stats` →
   `km_h3_stats`.
7. Later / deferred: Traccar API ingestion; merge of fuposta and the analytics worker. (User
   management is already built into `kalamaps_db` — commit `b0efb25`, on branch
   `feat/user-management` — not deferred.)

## Status / workspace

- **App leg shipped** on branch `feat/user-management` (commit `b0efb25`,
  unpushed): `kalamaps_db` + user-mgmt tables already bootstrap via the
  webservice. The pruner leg lands its tables in the same DB — merge/rebase order
  with the analytics branch is the only coordination point.
- Built: service contract ([pruner-contract.md](pruner-contract.html) —
  DB/API faces, lod_level direction pinned, LISTEN/NOTIFY design); supersedes
  the `points_schema.sql` draft (table was misnamed,
  misplaced in `traccar_db`, and lod-numbered backwards).
- Next steps (in order): **1)** implement the `kalamaps_pruner`
  service on the new algorithm (core from the pruner prototype +
  `lod_chain.py`, per the contract; despike deferred — see the algorithm
  section), **2)** fuposta alignment (control-plane DB face:
  heartbeat, job claim, settings snapshot; refresh_views/reingest jobs),
  **3)** analytics alignment (same, + unpublish :5001 behind a webservice
  proxy), **4)** a new **stats page for data exploration** in the
  webservice.
