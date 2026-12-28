---
title: Architecture & Pruner Plan
parent: Design
nav_order: 1
---

# KalaMaps data architecture & pruner-service plan

The decision record: principles and the shape they chose. Current wiring:
[contracts](contracts.html) + [Loader & Control Plane](loader-control-plane.html).
The pruner algorithm is in `pruner/pruner_core.py`, its behaviour pinned by
`pruner/tests/`. Goal: a **points-only visual overview of travel patterns**.

## Decided principles

1. **Split services on runtime profile, not on concern.** With one host and one
   Postgres, the textbook microservice wins (scale-out, team/polyglot
   independence) don't apply. Split only when dependency tree, cadence, or
   criticality genuinely differ. Concern-only splits = a distributed monolith
   (all the cost, little benefit). Target the _fewest_ services that respect real
   boundaries (~3 workers).
2. **One KalaMaps DB, mixed contents.** All KM-owned data (user management,
   pruner archive, h3 stats) lives in `kalamaps_db`. The
   database is **never dropped as a whole**, and nothing in it is `DROP`ed:
   `km_pruned` is the archival record once `km_positions` is a rolling window
   (Traccar still holds full history, but no KM service reads it → `km_pruned`
   is not regenerable in-place); only individually regenerable tables (h3 stats)
   get refreshed in place via **`TRUNCATE` + recompute** (keeps the table,
   indexes, grants, FKs).
3. **Regenerable vs precious is a per-table property, not a DB boundary.** It
   decides which tables may be `TRUNCATE`d + recomputed (h3 stats) and which must
   be backed up and never truncated (users, settings, pruned archive, hand-set
   device meta), but everything sits in one DB. No separate DB for precious data:
   h3 stats is the only regenerable family, and Postgres can't FK/join across DBs
   (`km_jobs.requested_by → km_users.id`).
4. **Don't pretend shared-DB services are independent.** Every worker touches the
   same Postgres instance; keep boundaries pragmatic, not dogmatic (no artificial
   "no shared tables" rule).
5. **`traccar_db` stays upstream-clean.** KM-specific tables leave it for
   `kalamaps_db` so traccar_db matches stock Traccar.
6. **One worker format, so packaging stays fluid.** Every Python worker is
   built the same way: cursor/watermark loop, chunked, sleep-on-empty,
   SIGTERM-graceful; own dir with Dockerfile + requirements.txt; config from the
   environment; supervised by `restart: unless-stopped` (no unsupervised `cmd &`;
   fuposta's `start.sh` ends the container when its ingestor exits); idempotent
   bootstrap of only its own `kalamaps_db` tables (columns added only when the
   catalog lacks them, under a lock timeout); reads of another service's tables
   only inside the retrying loop or behind a wait for that table (on a fresh
   volume the services start together); run/status into `km_jobs`. Containers are
   process supervision on one host, not microservices; a uniform format keeps
   merging and splitting them small compose changes.

## Services (webservice + workers around the shared Postgres)

| Service                  | Profile                                                   | Why its own boundary                                                                                                                        |
| ------------------------ | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `webservice` (SvelteKit) | UI + MVT tiles + settings/control plane                   | user-facing front; the only door to worker data APIs                                                                                        |
| `kalamaps_loader`        | light deps, continuous, all-device, map-critical          | copies Traccar history into `km_positions` over the REST API; consumers read `km_positions` / `km_pruned`, never `traccar_db` (principle 5) |
| `kalamaps_pruner`        | light deps, continuous, all-device, map-critical          | tiny image, continuous; an analytics experiment can't break the map                                                                         |
| `kalamaps_fuposta`       | h3 ingestor + read-only prediction/statistics API (:5000) | heavier deps; fronted by webservice proxies                                                                                                 |

`loader` and `pruner` are both light, continuous and map-critical; packaging them
in one container stays a small change. Trip analytics (trackintel) is not part of
this repository; if it returns it shares fuposta's profile.

## Databases

| DB            | Owner    | Notes                                                                                                          |
| ------------- | -------- | -------------------------------------------------------------------------------------------------------------- |
| `traccar_db`  | Traccar  | stock schema; **no KM service reads it**                                                                       |
| `kalamaps_db` | KalaMaps | all KM-owned data, precious and regenerable. Never dropped whole; h3 stats refreshed by `TRUNCATE` + recompute |

Table roster: [Loader & Control Plane](loader-control-plane.html); DDL and
semantics: [contracts](contracts.html). KalaMaps owns identity (`km_users`,
`km_sessions`); Traccar is an optional login provider.

## Data flow

```
Traccar REST API ─▶ kalamaps_loader ─▶ km_positions (raw copy, coverage-windowed buffer)
                                          └─▶ kalamaps_pruner ─▶ km_pruned ─┬─▶ MVT map (d_log2 ≥ zoom→tier)
                                                                            └─▶ h3 ingestor (fuposta) ─▶ km_h3_agg (+ km_h3_stats heavy)
```

## The pruner algorithm (validated)

- **Despike** is the loader's, not a pruner pre-pass: it flags `is_spike` once at
  ingest, so every consumer reads clean data ([contracts](contracts.html)).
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
  (`km_pruned`) + the two `d_log2`/`t_log2` axes.
- **Seeded dither**: pick seeded from the anchor point id → breaks the
  point-render aliasing fixed-distance causes, stays deterministic + path-
  independent.
- **Persistent cursor + decision horizon**: classify only rows older than
  now−300 s; tail waits for next run → **O(new) per run** and **batch ≡
  incremental**.
