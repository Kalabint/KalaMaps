---
title: Data Flow
nav_order: 4
---

# Data Flow

## Pipeline overview

```
Traccar server(s) ── /api/positions, paged per device
   │
   ▼
[loader · kalamaps_loader] ──► km_positions   raw rolling copy, despiked in place (is_spike)
   │                                             cursor: km_loader_state
   │  is_spike = false rows only
   ▼
[pruner · kalamaps_pruner] ──► km_pruned      every kept point tagged d_log2 / t_log2 (tiers: km_tiers)
   │                                             cursor: km_pruner_state
   ├──► /api/v1/mvt          ──► DeckGL MVTLayer
   ├──► /api/trip-replay     ──► replay scrubber
   │
   └──► [h3 ingestor · kalamaps_fuposta] ──► km_h3_agg  (+ km_h3_stats fine head in heavy mode)
             │  cursor: system_cursors (worker 'h3')       │
             │  upserts the coarse rollups itself, per chunk, no cron, no matviews
             ├──► km_h3_agg_all · km_h3_agg_by_dir
             ├──► /api/h3-cells ──► DeckGL H3HexagonLayer
             └──► fuposta API: /api/reachability · /api/route-eta · /api/predict-path
                               /api/route-stats · /api/query (proxied as /api/fuposta)
```

Everything downstream hangs off `km_pruned`: the H3 statistics are aggregated from the pruner output, so a change to the pruning algorithm affects the track tiles **and** the H3 branch. (Auth is deliberately out of scope here, see [Authentication](index.md#authentication) for the OIDC flow.)

The three writers, one compose service each:

- **Loader** (`loader/loader.py`): reads credentials from `km_connections` (enabled rows) and the device list from `km_devices`, pages Traccar's `/api/positions` per device into `km_positions`, and despikes in place (`is_spike`: NULL = pending, false = clean, true = spike; flagged rows stay as audit evidence). Values are stored **verbatim**, speed in knots, fixtime naive UTC, lon/lat as plain columns (no geometry yet). Raw depth is bounded per device by `km_devices.coverage_window` (NULL = full history), plus an opt-in retention cap (`loader.retention_enabled`, default depth 365 days); the reap only drops bands `km_pruned` already reconstructs, so it never opens an archive hole. Design notes: `docs/design/loader-control-plane.md`.
- **Pruner** (`pruner/pruner.py`): reads clean rows (`is_spike = false`) and writes `km_pruned`, a 1:1 copy of the *kept* rows (the pruner only decides which rows survive, never transforms them), building `geom` at insert and labelling each keep with `d_log2` (coarsest distance tier survived, keyed by log2(distance_m): 15 = 32768 m coarsest .. 3 = 8 m finest) and `t_log2` (NULL unless the point is a dwell bead; it holds the `log2_m` of the tier whose time cadence the bead satisfies, not a time value). Tier definitions live in `km_tiers` (seeded/edited by the webservice, `src/lib/server/tiers.ts`; the pruner seeds the identical set if absent). Commits only points older than a 300 s decision horizon; resumable per (server, device) via `km_pruner_state`.
- **H3 ingestor** (`future_position_stats/ingestor.py` + `ingestor.sql`, running alongside the Flask API inside `kalamaps_fuposta` via `start.sh`): streams `km_pruned` per (server, device) in id order in 50k chunks, round-robin over devices with `km_devices.h3_enabled`; the cursor is per (server, device) so one device's backfill never strands another behind a global high-water mark. Each chunk transactionally aggregates, upserts `km_h3_agg`, maintains the coarse rollups `km_h3_agg_all` / `km_h3_agg_by_dir` incrementally, and advances the cursor, this replaced the former pg_cron materialized-view model, so new cells appear within one chunk instead of a refresh cycle.

All services heartbeat into `km_workers` and claim maintenance jobs from `km_jobs` (`FOR UPDATE SKIP LOCKED`); runtime tunables are `km_settings` overrides.

## Tile Endpoints

KalaMaps serves spatial data through two independent endpoints, both auth-gated via SvelteKit's `(protected)` route group.

| Endpoint | Path | Format | Purpose |
|----------|------|--------|---------|
| MVT | `/api/v1/mvt/[z]/[x]/[y].mvt` | Protobuf (MVT) | Historical GPS tracks, rendered by DeckGL MVTLayer |
| H3 Cells | `/api/h3-cells/[z]/[x]/[y]` | JSON | H3 speed/density statistics, rendered by DeckGL H3HexagonLayer |

Both read `kalamaps_db` through the shared pool in `src/lib/server/storage/kalamapsDb.ts` (max 30 connections; `kmQueryLong` raises the statement timeout to 30 s for heavy tiles).

---

## MVT Endpoint

**Path:** `GET /api/v1/mvt/{z}/{x}/{y}.mvt`

**Auth:** Session + per-device authorisation via `authorizeDevices()` (`src/lib/server/security/permissions.ts`): effective access = `km_device_access` allow grants minus blocks (deny-overrides); admins see every device. Returns 204 if the caller has no authorised devices.

**Query parameters:**

| Param | Default | Description |
|-------|---------|-------------|
| `t_start` | now − 14 days | Start of time window (ISO 8601) |
| `t_end` | now | End of time window (ISO 8601) |
| `density_factor` | 1.0 | Multiplies snap-to-grid tolerance; increase to thin dense tiles |
| `device_ids` | all authorised | CSV of `serverId:deviceId` tokens, intersected with the authorised list |

**Device selection** is server-side: the requested `device_ids` are filtered against the caller's authorised (server, device) pairs, and the query unnests them as a pair set, device N on server A never matches device N on server B. A bare `deviceId` token (no server prefix) is accepted for backward compatibility but expands to *every* authorised server carrying that id.

**Layer structure:** a single layer `base_features`:

| Field | Type | Source column |
|-------|------|---------------|
| geometry | POINT | `geom` (4326, transformed to 3857) |
| `server_id` | text | `server_id` |
| `deviceid` | integer | `deviceid` |
| `timestamp` | integer (epoch s) | `fixtime` |
| `speed` | float, **knots** (verbatim; clients convert via `KNOTS_TO_KMH`, `src/lib/shared/units.ts`) | `speed` |
| `direction` | float | `course` |

**Zoom → LOD mapping:** `resolvePrunedTier()` (`src/lib/server/storage/kalamapsDb.ts`) picks the finest LOD whose `min_zoom <= z` from `km_tiers` (cached for the process lifetime; a tier edit needs a webservice restart and mandates a pruner rebuild anyway). With the default 13-tier ladder (owner: [LOD tier ladder](design/lod-tier-ladder.html)):

| Zoom | Tier (`log2_m`) | Prune distance / snap grid |
|------|-----------------|----------------------------|
| 0–3 | 15 | 32768 m |
| 4 | 14 | 16384 m |
| 5 | 13 | 8192 m |
| 6 | 12 | 4096 m |
| 7 | 11 | 2048 m |
| 8 | 10 | 1024 m |
| 9 | 9 | 512 m |
| 10 | 8 | 256 m |
| 11 | 7 | 128 m |
| 12–13 | 6 | 64 m |
| 14–17 | 5 | 32 m |
| 18 | 4 | 16 m |
| 19+ | 3 | 8 m |

Coarse is the **high** number: the key is `log2(distance_m)`, so a tier's set
grows as the key falls (`{d_log2 >= L} ⊆ {d_log2 >= L-1}`).

There is no raw-table bypass: every zoom reads `km_pruned` (`d_log2 >= 3` is the whole table).

**Thinning pipeline** (`src/lib/server/storage/queries/mvt.ts`):

1. Device filter: `(server_id, deviceid) IN` unnested pair set
2. Time filter: `fixtime BETWEEN t_start AND t_end`
3. LOD filter: `d_log2 >= level`; the level is inlined as an integer **literal** so the planner matches the partial GiST indexes `km_pruned_geom_dN (geom) WHERE d_log2 >= N` (a bind parameter would not). `t_log2` keepalive beads are deliberately *not* OR-ed in; that would defeat partial-index matching for a rounding-error fraction of rows.
4. Spatial filter: `ST_Intersects(geom, tile_bbox)`
5. Snap to grid: `ST_SnapToGrid(geom_3857, tolerance)`, tolerance = tier `distance_m` × `density_factor`, min 1
6. Deduplicate per `(server_id, deviceid, snapped_geom)`, keeping the newest point
7. `ST_AsMVT` with `mvtConfig` extent/buffer/clip (`src/lib/server/config/index.ts`) → protobuf

**Caching:** `Cache-Control: public, max-age=3600`; the source table is echoed in `X-KalaMaps-Source`.

---

## H3 Cells Endpoint

**Path:** `GET /api/h3-cells/{z}/{x}/{y}`

**Auth:** Session check only, by design not device-gated: the H3 tables are device/server-blind aggregates (a device's contribution cannot even be subtracted; tdigests don't subtract).

**Modes:** `km_settings` key `fuposta.h3_mode` (default `light`, cached 5 s). Heavy additionally maintains the fine head `km_h3_stats` (168-bin hour-of-week, per device); in light mode `collapse=none` silently degrades to `day`; the exact week-hour view is heavy-only.

**Query parameters:**

| Param | Default | Description |
|-------|---------|-------------|
| `resolution` | from zoom | H3 resolution, clamped 2–12 (`src/lib/server/h3Resolution.ts`: z<2→2, z<4→4, z<7→6, z<10→8, z<13→10, else 12) |
| `collapse` | `none` | Time aggregation: `none` (hour-of-week, heavy only), `day` (hour-of-day), `all` |
| `time_bin` | current hour-of-week | 0–167 (`none`) or 0–23 (`day`) |
| `direction_bin` | null | Filter to a 30° direction slice (0–11) |
| `speed_floor` / `speed_ceil` | 0 / 200 | km/h band for `occ`: occupancy counts only time moving inside the band (ceil ≥ 200 = open-ended) |
| `accel_thresh` | 2.5 | m/s² threshold (clamp 0.5–15) for the symmetric hard-accel/hard-brake shares |

**Response:** JSON array of `{h3_index, n, mean_speed, occ, accel_share, brake_share, p10, p50, p90}`. `n` is the fix count (sufficiency gate); `mean_speed = sum_speed / t` (time-weighted km/h); `occ` is dwell seconds inside the speed band, derived from the time-weighted speed tdigest; the accel/brake shares come from the 0-centered signed acceleration tdigest at ±`accel_thresh`; p10/p50/p90 are time-weighted speed percentiles. No geometry, DeckGL derives cell boundaries client-side from the `h3_index`.

**Data source selection:**

| collapse | direction_bin | resolution | Source |
|----------|---------------|------------|--------|
| `all` | null | 2/4/6/8/10 | `km_h3_agg_all` (res ≤ 6: cell-centre-in-bbox filter, robust at world zoom; res 8/10: viewport-cell PK match) |
| `all` | set | 10 | `km_h3_agg_by_dir` (stores no digests → p10/p50/p90 come back null) |
| `all` | otherwise | 12 or non-pre-rolled | query-time parent rollup of `km_h3_agg` |
| `day` | any | any | `km_h3_agg` with the hour filter (expression indexes cover res 8/10) |
| `none` (heavy) | any | any | `km_h3_stats` with the `time_bin` filter |

Only the `none` path has a density fallback: cells with `n < 30` re-aggregate at `resolution − 2` (min 4) so sparse cells don't appear at full resolution. The parent-cell predicate must stay in `h3index` space; an extra `::bigint` cast is a different expression and forfeits the expression indexes (this was a tile statement-timeout).

**Caching:** `max-age=3600` for `collapse=all`; `max-age=300` otherwise. An untileable viewport (`h3_polygon_to_cells` domain error at extreme zooms) returns `200 []`, not a 500.

---

## H3 Cell Directions Endpoint

**Path:** `GET /api/h3-cell-dir?h3=<hex>&resolution=10|12`, all 12 direction bins for ONE cell; backs the Traffic-map cell inspector's windrose. Same auth model as H3 cells.

Direction rollups exist only at r10 (`km_h3_agg_by_dir`, all-time) and r12 (`km_h3_agg`, summed over `hour_of_day`); other resolutions 400. Response: `[{direction_bin, n, t, mean_speed}]` (time-weighted km/h; bins with no data are absent). The bin bearings are NOT uniform 30°, the client re-derives the ingestor's per-cell 6-edge + 6-vertex scheme (`cellBinCenters` in `src/lib/components/stats/cellInspector.ts`, a port of `h3_utils.cell_bin_centers` pinned against Python reference values in its test) and width-normalizes dwell before drawing petals. `max-age=300`.

---

## Reachability / Route ETA / Predict Path / Route Stats

Webservice routes proxying the fuposta Flask API (`future_position_stats/fuposta.py`, shared proxy `src/lib/server/fupostaProxy.ts`): the four below, plus `GET /api/fuposta?lat=&lon=&course=&detail=` → fuposta `/api/query` (`bp_query.py`, per-cell stats for one point, tiered fallback week-hour → hour-of-day → all; the week-hour tier is heavy-only). Same auth model as H3 cells: session-gated, not device-gated.

### Reachability

**Path:** `GET /api/reachability?lat=&lon=&minutes=` → `bp_reachability.py`. `minutes` defaults to 20, clamped 1–60.

**Algorithm:**

- Dijkstra flood fill on H3 resolution-10 cells (cap 100 000 cells). One cell is popped and finalised per iteration; on a frontier cache miss the speed lookups for the neighbours of the next `_PREFETCH_HORIZON` (200) heap entries are warmed in the same round trip. Peeking amortises the query the way a batch would without breaking Dijkstra's invariant: the earlier code popped 200 cells *before* expanding any of them, which finalised cells 2..200 at costs no cheaper neighbour had relaxed yet and returned 59-70% less area with times inflated by a median of 11 to 19 min on a 30-60 min budget ([benchmark](design/reachability-flood-bench.html))
- Speed per cell from `km_h3_agg_all` at `resolution = 10` (gate `n ≥ 5`): `speed = sum_speed / t`, `cv² = m2·t / sum_speed²` (`speed_lookup.py`)
- Directional refinement from `km_h3_agg_by_dir` at resolution 10 (gate `n ≥ 3` per bin): the primary + secondary bearing bins are combined time-weighted (Σ`sum_speed` / Σ`t`) to handle courses near bin boundaries. The query pins all twelve `direction_bin` values explicitly so the `(resolution, direction_bin, cell)` PK can drive a ScalarArrayOp; left unconstrained, that middle column makes PG17 walk the whole `resolution = 10` subtree and this one lookup becomes 94% of the flood
- Jensen's inequality correction: `effective_speed = speed / (1 + cv²)`, cv² capped at 2.0, E[t] ≥ dist/E[v]; the penalty grows with speed variance
- Sparse-cell fallback: an r10 cell that was touched (`n ≥ 1`) but misses the gate borrows its r8 parent's mean from `km_h3_agg_all` at `resolution = 8` (gate `n ≥ 50`, cv² = 0). Cells with no r10 observations at all are walls.

**Response:** `{origin_cell, max_minutes, cell_count, elapsed_ms, cells: [{h3_index, minutes}]}`.

### Route ETA

**Path:** `POST /api/route-eta` with `{coords: [[lon,lat],…], osrm_duration_s?, osrm_distance_m?}` → `bp_route_eta.py`. Buckets the OSRM geometry into res-12 cells and reads `km_h3_agg` exact-cell (at most 24×12 rows per cell) with a tiered fallback per cell: current hour + direction pair → direction pair all-hours → all rows (gate `n ≥ 10` each). Cells with no data are gap-filled from neighbours along the route, then from the OSRM average speed if provided. The `eta_min_s`/`eta_max_s` band is ±1.96σ from the time-weighted speed variance, combined per r8 group via the parallel-variance identity. Response: `{eta_s, eta_min_s, eta_max_s, p50_speed_kmh, cells_total, cells_matched, confidence, eta_profile}`.

### Predict Path

**Path:** `GET /api/predict-path?lat=&lon=&course=&steps=` → `bp_predict_path.py`. Dead-reckons up to `steps` (default 12, max 24) 10 s segments through the H3 grid using historical speed + heading. Heavy mode reads `km_h3_stats` (the only table with the 168-bin week-hour key); light reads `km_h3_agg`, so the week-hour tiers degrade to hour-of-day (`stats.py`). Response: `{segments: [{lon, lat, speed_kmh, heading, eta_s, tier}], horizon_s}`.

### Route Stats

**Path:** `POST /api/route-stats` with `{coords: [[lon,lat],…], mode: "speed"|"fold", hour?}` → `bp_route_stats.py`. Backs the "Route analysis" tool (`/statistics/route-analysis`). The route geometry is unrolled to one entry per **distinct res-12 cell** at its first entry point; consecutive vertices are bridged with `h3.grid_path_cells` so the cell sequence has no gaps (unlike route-eta, which samples vertices only), and each segment's distance is split equally over its path cells (`cum_km`).

- **`mode=speed`**: speed distribution × distance: per route position, merge the `km_h3_agg` t-digests of that exact cell (direction filtered to the route-bearing pair; optional `hour` 0–23 slices `hour_of_day`) and evaluate the merged CDF at 2 km/h edges 0–190. Merging digests is distribution-safe where folding stored bins is not; `t_digest_state IS NULL` rows are excluded, gate `Σn ≥ 10` per position. Response: `{edges, n_floor, cells_total, cells_matched, positions: [{pos, cum_km, n, t, cdf}]}`.
- **`mode=fold`**: minute-of-hour occupancy straight from `km_pruned` (fold-at-build: a stored hour bin cannot be folded after the fact): rows join per cell via `ST_Intersects` with the cell boundary polygon, moving-only (≥ 5 km/h), course within ±90° of the route bearing at that cell, fixtime folded onto the 3600 s clock face in 15 s bins (240). Weight = `skipped_points + 1`: `km_pruned` is decimated and each kept row stands for that many source fixes, their times collapse onto the kept fixtime, a ≤ keepalive-interval smear, acceptable at 15 s bins. Response: `{bin_s, n_bins, min_kmh, cells_total, cells_matched, positions: [{pos, cum_km, w, bins}]}`.

Per-request cell caps: `MAX_SPEED_CELLS = 20000`, `MAX_FOLD_CELLS = 8000` (~150 km route at fold), over-cap → 400. They bound one request's index-probe count (measured on `km_pruned`: 2576 fold cells → 668 ms, 3029 speed cells → 482 ms), not a known cliff.

---

## Trip Replay

**Path:** `GET /api/trip-replay/{deviceId}?from=&to=&zoom=&server=`

**Auth:** Session + device authorisation (403 if the device is not in the caller's authorised list). Optional `?server=` qualifies the device; without it the first authorised server carrying that id is used, deterministic, and never merges two servers' trajectories into one trip.

Returns ordered positions for one device over a time window, used by the replay scrubber. Reads `km_pruned` with the **same** `d_log2 >= level` predicate as the MVT path, the level resolved from `km_tiers` for `zoom` (default 14). Two extras over the MVT query:

- the range's true **first and last fixes are always included** regardless of LOD; at coarse levels the real trip endpoints usually carry a low `d_log2` (they survived only the fine tiers) and would be dropped, starting the overview/playhead mid-trip;
- `(0, 0)` positions are excluded.

**Response:** JSON `{ metadata: { layer, detail, pointCount }, positions: [{ ts, lat, lng, speed, course, alt }] }`, ordered by `fixtime`; `ts` is epoch ms; speed is converted to km/h (`speed * 1.852`) here, unlike the MVT layer.

**Caching:** `Cache-Control: private, max-age=60`

---

## Database Tables

All tables live in `kalamaps_db`, keyed `(server_id, deviceid, id)` where per-position; `server_id` is the `km_connections` slug, because Traccar ids are unique only within one server.

### Positions (loader / pruner)

| Table | Owner | Contents |
|-------|-------|----------|
| `km_positions` | loader | Raw rolling copy of Traccar positions, verbatim units (knots, naive-UTC fixtime); `is_spike` despike verdict, spikes retained for audit (`loader/schema.sql`) |
| `km_loader_state` | loader | Per-(server, device) cursors: despiked edge, backfill front, earliest-history probe |
| `km_pruned` | pruner | Kept rows 1:1 + `geom`, `d_log2`/`t_log2`, `skipped_points` (input fixes each keep represents, feeds the loader's reap gate); partial GiST indexes `km_pruned_geom_d4..d15` (+ covering `_c` variants on d6/d7/d8/d10/d12), full-table GiST for the 8 m tier (`pruner/schema.sql`) |
| `km_pruner_state` | pruner | Per-(server, device) resume cursor + carried state |

### Control plane (webservice)

| Table | Contents |
|-------|----------|
| `km_connections` | Traccar data sources and/or OIDC IdPs; the loader reads enabled data-source rows for creds |
| `km_devices` | Device registry (server-manager synced); `h3_enabled` opts a device into H3 ingestion. `coverage_window` is the per-device coverage **demand** (NULL = full history, interval = rolling window): the loader reconciles actual raw depth toward it, it is not a passive cap |
| `km_tiers` | The LOD ladder (log2_m, distance_m, time_min, min_zoom), 13 tiers: read by pruner and MVT/trip-replay zoom resolution |
| `km_settings` | Runtime overrides (`fuposta.h3_mode`, `loader.*`, `pruner.*`); defaults live in consumer code |
| `km_jobs` | Job queue (`pruner.rebuild`, `fuposta.rebuild`, `loader.fetch`, …), claimed with `FOR UPDATE SKIP LOCKED` |
| `km_workers` | Worker liveness heartbeats (the System page reads these) |

Schema in `src/lib/server/storage/kalamapsDb.ts`, which also owns the auth tables (`km_users`, `km_sessions`, `km_device_access`, `km_audit`).

### H3 statistics (ingestor)

Bin semantics (`future_position_stats/ingestor_schema.sql`, `ingestor.sql`): cells are H3 **resolution 12**; `time_bin` 0–167 = ISO dow×24 + hour from naive-UTC fixtime (Mon 00 = 0); `hour_of_day` = `time_bin % 24`; `direction_bin` 0–11 = 30° azimuth slices. Weighting: `n` = fix count (the sufficiency gate), `t` = Σ Δt dwell seconds; `sum_speed`/`m2`/`sum_cos`/`sum_sin` are Δt-weighted, so mean speed = `sum_speed / t`. Move segments (Δt ≤ 30 s, implied speed 5–250 km/h) are clipped through every res-12 cell they cross, sharing Δt proportional to in-cell length; dwells cap Δt at 300 s in the start cell. Two tdigests per group: time-weighted speed and signed acceleration (clamped ±15 m/s²).

| Table | Grain |
|-------|-------|
| `km_h3_agg` | Device/server-blind: (h3_index@res12, hour_of_day, direction_bin), always maintained, the common consumer table |
| `km_h3_agg_all` | Rollup Σ over hour + direction, per (resolution ∈ {2,4,6,8,10}, parent cell): low-zoom tiles + reachability |
| `km_h3_agg_by_dir` | Rollup Σ over hour, direction kept, resolution 10 only: directional speed reads |
| `km_h3_stats` | Heavy mode only: fine head per (server_id, h3_index, time_bin 0–167, direction_bin, device_id) |
| `system_cursors` | Per-(worker, server, device) ingest cursor; worker `h3` holds the last processed `km_pruned` id |

The rollups are upserted incrementally inside the same transaction as each ingest chunk (`km_h3_ingest_chunk`), so low zoom stays as fresh as street zoom; `km_h3_build_prerolls()` exists only for cold starts and post-rebuild refresh. Because the agg tables are additive and device-blind, removing a device requires the `fuposta.rebuild` job (wipe + re-ingest from `km_pruned`), contributions cannot be subtracted.
