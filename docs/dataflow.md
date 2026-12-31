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
             │  cursor: system_cursors (worker 'h3'), forward in (fixtime, id)
             │  upserts the coarse rollups itself, per chunk
             ├──► km_h3_agg_all · km_h3_agg_by_dir · km_h3_agg_by_hour
             ├──► /api/h3-cells ──► DeckGL H3HexagonLayer
             └──► fuposta API: /api/reachability · /api/route-eta · /api/predict-path
                               /api/route-stats · /api/query (proxied as /api/fuposta)
```

OsmAnd phones ([`/api/osmand`](design/osmand-ingest.html)) and [imported files](#track-import) write into `km_positions` too.

Everything downstream hangs off `km_pruned`: the H3 statistics are aggregated from the pruner output, so a change to the pruning algorithm affects the track tiles **and** the H3 branch. (Auth is deliberately out of scope here, see [Authentication](index.md#authentication) for the OIDC flow.)

The three writers, one compose service each:

- **Loader** (`loader/loader.py`): reads credentials from `km_connections` (enabled rows) and the device list from `km_devices`, pages Traccar's `/api/positions` per device into `km_positions`, and despikes in place (`is_spike`: NULL = pending, false = clean, true = spike; flagged rows stay as audit evidence). Values are stored **verbatim**, speed in knots, fixtime naive UTC, lon/lat as plain columns (no geometry yet). Raw depth is bounded per device by `km_devices.coverage_window` (NULL = full history), plus an opt-in retention cap (`loader.retention_enabled`, default depth 365 days); the reap only drops bands `km_pruned` already reconstructs, so it never opens an archive hole. Design notes: `docs/design/loader-control-plane.md`.
- **Loader, import step**: claims one stored file (`km_file_import`) at a time and works it in a process of its own (`loader/track_import.py`), then queues `pruner.reprune` for the span.
- **Pruner** (`pruner/pruner.py`): reads clean rows (`is_spike = false`) and writes `km_pruned`, a 1:1 copy of the _kept_ rows (the pruner only decides which rows survive, never transforms them), building `geom` at insert and labelling each keep with `d_log2` (coarsest distance tier survived, keyed by log2(distance_m): 15 = 32768 m coarsest .. 3 = 8 m finest) and `t_log2` (NULL unless the point is a dwell bead; it holds the `log2_m` of the tier whose time cadence the bead satisfies, not a time value). Tier definitions live in `km_tiers` (seeded/edited by the webservice, `src/lib/server/tiers.ts`; the pruner seeds the identical set if absent). Commits only points older than a 300 s decision horizon; resumable per (server, device) via `km_pruner_state`.
- **H3 ingestor** (`future_position_stats/ingestor.py` + `ingestor.sql`, running alongside the Flask API inside `kalamaps_fuposta` via `start.sh`): streams `km_pruned` per (server, device) forward in (`fixtime`, `id`) order in 50k chunks, continuously over devices with `km_devices.h3_enabled` that are not `disabled` (one in-flight chunk per device, a device is resubmitted as soon as its chunk returns); the cursor is per (server, device) so one device's backfill never strands another behind a global high-water mark. Each chunk transactionally aggregates, upserts `km_h3_agg`, maintains the coarse rollups (`km_h3_agg_all`, `km_h3_agg_by_dir`, `km_h3_agg_by_hour`) incrementally and advances the cursor, so new cells appear within one chunk.

Loader, pruner and ingestor heartbeat into `km_workers` and claim maintenance jobs from `km_jobs` (`FOR UPDATE SKIP LOCKED`); runtime tunables are `km_settings` overrides.

## Tile Endpoints

KalaMaps serves the map's spatial data through three endpoints, all auth-gated via SvelteKit's `(protected)` route group.

| Endpoint | Path                          | Format         | Purpose                                                                                                                           |
| -------- | ----------------------------- | -------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| MVT      | `/api/v1/mvt/[z]/[x]/[y].mvt` | Protobuf (MVT) | Historical GPS tracks, rendered by DeckGL MVTLayer                                                                                |
| H3 Cells | `/api/h3-cells/[z]/[x]/[y]`   | JSON           | H3 speed/density statistics, rendered by DeckGL H3HexagonLayer                                                                    |
| H3 Flow  | `/api/h3-flow/[z]/[x]/[y]`    | JSON           | Direction modes per cell; particles walk them in the Traffic map's Flow view; the page's `v=` is ignored, it retires cached tiles |

All read `kalamaps_db` through the shared pool in `src/lib/server/storage/kalamapsDb.ts` (max 30 connections; `kmQueryLong` raises the statement timeout to 30 s for heavy tiles).

---

## MVT Endpoint

**Path:** `GET /api/v1/mvt/{z}/{x}/{y}.mvt`

**Auth:** Session + per-device authorisation via `authorizeDevices()` (`src/lib/server/security/permissions.ts`): effective access = `km_device_access` allow grants minus blocks (deny-overrides); admins see every device. Returns 204 if the caller has no authorised devices.

**Query parameters:**

| Param            | Default        | Description                                                             |
| ---------------- | -------------- | ----------------------------------------------------------------------- |
| `t_start`        | now − 14 days  | Start of time window (ISO 8601)                                         |
| `t_end`          | now            | End of time window (ISO 8601)                                           |
| `density_factor` | 1.0            | Multiplies snap-to-grid tolerance; increase to thin dense tiles         |
| `device_ids`     | all authorised | CSV of `serverId:deviceId` tokens, intersected with the authorised list |

**Device selection** is server-side: the requested `device_ids` are filtered against the caller's authorised (server, device) pairs, and the query unnests them as a pair set, device N on server A never matches device N on server B. A token without a server names no device; a value with no other token → 401.

**Layer structure:** a single layer `base_features`:

| Field       | Type                                                                                       | Source column                      |
| ----------- | ------------------------------------------------------------------------------------------ | ---------------------------------- |
| geometry    | POINT                                                                                      | `geom` (4326, transformed to 3857) |
| `server_id` | text                                                                                       | `server_id`                        |
| `deviceid`  | integer                                                                                    | `deviceid`                         |
| `timestamp` | integer (epoch s)                                                                          | `fixtime`                          |
| `speed`     | float, **knots** (verbatim; clients convert via `KNOTS_TO_KMH`, `src/lib/shared/units.ts`) | `speed`                            |
| `direction` | float                                                                                      | `course`                           |
| `altitude`  | float, verbatim; absent on a feature whose fix has none                                    | `altitude`                         |

**Zoom → LOD mapping:** `resolvePrunedTier()` (`src/lib/server/storage/kalamapsDb.ts`) picks the finest LOD whose `min_zoom <= z` from `km_tiers` (cached for the process lifetime; a tier edit needs a webservice restart and mandates a `pruner.backfill` anyway). With the default ladder (owner: [LOD tier ladder](design/lod-tier-ladder.html)):

| Zoom  | Tier (`log2_m`) | Prune distance / snap grid |
| ----- | --------------- | -------------------------- |
| 0–3   | 15              | 32768 m                    |
| 4     | 14              | 16384 m                    |
| 5     | 13              | 8192 m                     |
| 6     | 12              | 4096 m                     |
| 7     | 11              | 2048 m                     |
| 8     | 10              | 1024 m                     |
| 9     | 9               | 512 m                      |
| 10    | 8               | 256 m                      |
| 11    | 7               | 128 m                      |
| 12–13 | 6               | 64 m                       |
| 14–17 | 5               | 32 m                       |
| 18    | 4               | 16 m                       |
| 19+   | 3               | 8 m                        |

Coarse is the **high** number: the key is `log2(distance_m)`, so a tier's set
grows as the key falls (`{d_log2 >= L} ⊆ {d_log2 >= L-1}`).

There is no raw-table bypass: every zoom reads `km_pruned` (`d_log2 >= 3` is the whole table).

**Thinning pipeline** (`src/lib/server/storage/queries/mvt.ts`):

1. Device filter: `(server_id, deviceid) IN` unnested pair set
2. Time filter: `fixtime BETWEEN t_start AND t_end`
3. LOD filter: `d_log2 >= level`; the level is inlined as an integer **literal** so the planner matches the partial GiST indexes `km_pruned_geom_d*`, each `WHERE d_log2 >= N` (a bind parameter would not). `t_log2` keepalive beads are deliberately _not_ OR-ed in; that would defeat partial-index matching for a rounding-error fraction of rows. From level 6 up the scan is index-only on `km_pruned_geom_d*_i`, which needs the tile box kept in a `MATERIALIZED` CTE: with the box folded in, the planner ANDs bitmaps of other indexes and reads the table.
4. Spatial filter: `ST_Intersects(geom, tile_bbox)`
5. Grid cell per point: `floor(x / tolerance)`, `floor(y / tolerance)` in 3857; tolerance = tier `distance_m` (min 1) × `density_factor`
6. Deduplicate per `(server_id, deviceid, cell)`, keeping the point of the coarsest tier, among those the newest, by hash aggregate (no sort of the box's rows). So the levels nest ([LOD tier ladder](design/lod-tier-ladder.html))
7. `ST_AsMVT` with `mvtConfig` extent/buffer/clip (`src/lib/server/config/index.ts`) → protobuf

**Caching:** `Cache-Control: private, max-age=3600`; the source table is echoed in `X-KalaMaps-Source`. The client's address carries `rule` (`trackPoints.ts`), counted up when a tile's points are picked differently; the server does not read it.

---

## H3 Cells Endpoint

**Path:** `GET /api/h3-cells/{z}/{x}/{y}`

**Auth:** Needs a device grant (admins pass), `requireStatsAccess`; not filtered per device, because the H3 tables are device/server-blind aggregates (a device's contribution cannot even be subtracted; tdigests don't subtract). `Cache-Control` is `private`.

**Modes:** `km_settings` key `fuposta.h3_mode` (default `light`, cached 5 s). Heavy additionally maintains the fine head `km_h3_stats` (168-bin hour-of-week, per device); in light mode `collapse=none` silently degrades to `day`; the exact week-hour view is heavy-only.

**Query parameters:**

| Param                        | Default   | Description                                                                                                   |
| ---------------------------- | --------- | ------------------------------------------------------------------------------------------------------------- |
| `resolution`                 | from zoom | H3 resolution, clamped 2–12 (`src/lib/shared/h3Resolution.ts`: z<2→2, z<4→4, z<7→6, z<10→8, z<13→10, else 12) |
| `collapse`                   | `none`    | Time aggregation: `none` (hour-of-week, heavy only), `day` (hour-of-day), `all`                               |
| `time_bin`                   | now       | 0–167 (`none`) or 0–23 (`day`). Default: the current hour of the week, with `day` the current hour of the day |
| `speed_floor` / `speed_ceil` | 0 / 200   | km/h band for `occ`: occupancy counts only time moving inside the band (ceil ≥ 200 = open-ended)              |
| `accel_thresh`               | 2.5       | m/s² threshold (clamp 0.5–15) for the symmetric hard-accel/hard-brake shares                                  |
| `min_n`                      | 5         | Cells with fewer contributions are left out (clamp 1–1000)                                                    |

**Response:** JSON array of `{h3_index, n, mean_speed, occ, accel_share, brake_share, p10, p50, p90}`. `n` is the contribution count (sufficiency gate; not a fix count, see [n/t weighting](design/h3-light-heavy-mode.html)); `mean_speed = sum_speed / t` (time-weighted km/h); `occ` is dwell seconds inside the speed band, derived from the time-weighted speed tdigest; the accel/brake shares come from the 0-centered signed acceleration tdigest at ±`accel_thresh`; p10/p50/p90 are time-weighted speed percentiles. No geometry, DeckGL derives cell boundaries client-side from the `h3_index`.

**Data source selection:**

All directions together: a direction bin id names a direction only within its own cell (see the bin semantics below), so there is no map-wide filter by bin.

| collapse       | resolution           | Source                                                                                                        |
| -------------- | -------------------- | ------------------------------------------------------------------------------------------------------------- |
| `all`          | 2/4/6/8/10           | `km_h3_agg_all` (res ≤ 6: cell-centre-in-bbox filter, robust at world zoom; res 8/10: viewport-cell PK match) |
| `all`          | 12 or non-pre-rolled | query-time parent rollup of `km_h3_agg`                                                                       |
| `day`          | 2/4/6                | `km_h3_agg_by_hour` (cell-centre-in-bbox filter), once its comment reads `ready`; until then `km_h3_agg`      |
| `day`          | 8/10/12              | `km_h3_agg` with the hour filter (expression indexes cover res 8/10)                                          |
| `none` (heavy) | any                  | `km_h3_stats` with the `time_bin` filter                                                                      |

Only the `none` path has a density fallback: cells with `n < 30` re-aggregate at `resolution − 2` (min 4) so sparse cells don't appear at full resolution. The parent-cell predicate must stay in `h3index` space; an extra `::bigint` cast is a different expression and forfeits the expression indexes, which runs the tile into the statement timeout.

**Caching:** `max-age=3600` for `collapse=all`; `max-age=300` otherwise. An untileable viewport (`h3_polygon_to_cells` domain error at extreme zooms) returns `200 []`, not a 500.

**On the map:** no tile is drawn over another: a parent stays alone until everything that replaces it is in. A tile's cells fade in where nothing was drawn, unless they were in memory. Once the view is in, the tiles one step around it are asked for, behind every other tile request and withdrawn when the view moves on; not while the hour player runs.

---

## H3 Flow Endpoint

**Path:** `GET /api/h3-flow/{z}/{x}/{y}?hour=0..23&min_n=`, the direction modes behind the Traffic map's Flow view. Same auth model as H3 cells. Decisions: [traffic flow](design/traffic-flow.html).

| Tile zoom | Source                     | `hour`                                      | Bearing                                           |
| --------- | -------------------------- | ------------------------------------------- | ------------------------------------------------- |
| 12-16     | `km_h3_agg`, res 12        | filters `hour_of_day`; all hours without it | mean of what the bin drove (`sum_sin`, `sum_cos`) |
| 10-11     | `km_h3_agg_by_dir`, res 10 | ignored (the rollup has none)               | the bin's centre (`km_dir_bins`)                  |

At res 12 only the children of the res-10 cells in `km_h3_agg_by_dir` are looked up, those whose centre is in the tile: nearly all of a tile's res-12 cells were never driven. Other zooms answer 400. Response: `[[lon, lat, [[bearing, kmh, n, s, r], ...]], ...]`, the cell centre, then per direction bin the true bearing in degrees, the mean km/h (res 12 by distance, res 10 by time), the contribution count, the seconds per contribution (at most 99) and how much its directions agree (0..1; res 10: 1). Standing time is not filtered here: the walk reads it from `s`. Bins with `n < min_n` (default 1: the walk weighs the counts itself) or without speed are left out. `max-age=300` with an hour, else 3600. 503 while fuposta has not created `km_dir_bins` (zooms 10-11).

---

## H3 Cell Directions Endpoint

**Path:** `GET /api/h3-cell-dir?h3=<hex>&resolution=10|12`, the direction bins of ONE cell; backs the Traffic-map cell inspector's windrose. Same auth model as H3 cells.

Direction rollups exist only at r10 (`km_h3_agg_by_dir`, all-time) and r12 (`km_h3_agg`, summed over `hour_of_day`); other resolutions 400. Response: `[{direction_bin, n, t, mean_speed, centre, lo, width}]` in compass order (time-weighted km/h; bins with no data are absent): each bin with its centre, start and width in degrees from the cell's own geometry (`km_dir_bins`). The windrose draws each petal over its bin and sizes it by dwell per degree (`t / width`), since bins differ in width. 503 while fuposta has not created `km_dir_bins`. `max-age=300`.

---

## Reachability / Route ETA / Predict Path / Route Stats

Webservice routes proxying the fuposta Flask API (`future_position_stats/fuposta.py`, shared proxy `src/lib/server/fupostaProxy.ts`): the four below, the two halves of route-stats (`route-cells`, `cell-stats`), plus `GET /api/fuposta?lat=&lon=&course=&detail=` → fuposta `/api/query` (`bp_query.py`, per-cell stats for one point, tiered fallback week-hour → hour-of-day → all; the week-hour tier is heavy-only). Same auth model as H3 cells: needs a device grant (the check lives in the proxy). Proxy errors: an upstream non-2xx JSON body passes through with its own status; an unreachable or non-JSON upstream → 502. fuposta's API connections give up on a statement after `FUPOSTA_STATEMENT_TIMEOUT_MS` (default 25000, below gunicorn's 30 s worker timeout) and answer 504. The route strip is one component for the map (live follow) and Replay (the drive at the playhead). Replay asks `route-stats` once per stretch of the drive and UTC hour, at most one request per few seconds, and predicts no path: the drive is the way ahead (`utils/replayStrip.ts`).

### Reachability

**Path:** `GET /api/reachability?lat=&lon=&minutes=` → `bp_reachability.py`. `minutes` defaults to 20, clamped 1–60.

**Algorithm:**

- Dijkstra flood fill on H3 resolution-10 cells (cap 100 000 cells). One cell is popped and finalised per iteration; on a frontier cache miss the speed lookups for the neighbours of the next `_PREFETCH_HORIZON` (200) heap entries are warmed in the same round trip. Peeking amortises the query the way a batch would without breaking Dijkstra's invariant. Popping a batch _before_ expanding any of it finalises cells at costs no cheaper neighbour has relaxed yet: with batches of 200, from two city origins on budgets of 30 to 60 min, 30-70% less area and times inflated by a median of 4 to 19 min
- Speed per cell from `km_h3_agg_all` at `resolution = 10` (gate `n ≥ 5`): `speed = sum_speed / t`, `cv² = m2·t / sum_speed²` (`speed_lookup.py`)
- Directional refinement from `km_h3_agg_by_dir` at resolution 10 (gate `n ≥ 3` per bin): the travel direction's bin and the nearer neighbouring bin, from the entered cell's own bins (`dir_bins.pair`), are combined time-weighted (Σ`sum_speed` / Σ`t`) to handle courses near bin boundaries. The query pins every `direction_bin` id (0–11) explicitly so the `(resolution, direction_bin, cell)` PK can drive a ScalarArrayOp; left unconstrained, that middle column makes PG17 walk the whole `resolution = 10` subtree and this one lookup becomes 94% of the flood
- Jensen's inequality correction: `effective_speed = speed / (1 + cv²)`, cv² capped at 2.0, E[t] ≥ dist/E[v]; the penalty grows with speed variance
- Sparse-cell fallback: an r10 cell that was touched (`n ≥ 1`) but misses the gate borrows its r8 parent's mean from `km_h3_agg_all` at `resolution = 8` (gate `n ≥ 50`, cv² = 0). Cells with no r10 observations at all are walls.

**Response:** `{origin_cell, max_minutes, cell_count, elapsed_ms, cells: [{h3_index, minutes}]}`.

### Route ETA

**Path:** `POST /api/route-eta` with `{coords: [[lon,lat],…], osrm_duration_s?, osrm_distance_m?}` → `bp_route_eta.py`. Cuts every segment of the geometry into pieces of at most 100 m, prices each piece by the res-12 cell in its middle ([Route ETA](design/route-eta.html)) and reads `km_h3_agg` exact-cell (one probe per cell, at most 24×12 rows) with a tiered fallback per cell: current hour + direction pair → direction pair all-hours → all rows (gate `n ≥ 10` each). A run of cells without data that earlier passes jumped ([Jumps](#jumps-through-tunnels)) takes their median speed. A cell with no data is interpolated when it lies in a run of at most 25 such cells between two matched cells (`MAX_FILL_RUN`); the rest take the OSRM average speed if provided, else the distance-weighted mean of the matched cells; every priced cell is floored at 5 km/h. When no cell on the route matches, the answer is 404 "No historical speed data for this route": the fallback fills holes in a route that has history, it never prices a route that has none. The map's route panel then shows "unavail." in its historical column beside OSRM's own duration. The `eta_min_s`/`eta_max_s` band is ±1.96σ from the time-weighted speed variance, combined per r8 group via the parallel-variance identity. Response: `{eta_s, eta_min_s, eta_max_s, p50_speed_kmh, cells_total, cells_matched, cells_interpolated, cells_jumped, cells_fallback, confidence, coverage_dist, eta_profile}`.

### Predict Path

**Path:** `GET /api/predict-path?lat=&lon=&course=&speed=&horizon=&reach=&trail=&device=`, in the webservice. Algorithm and numbers: [Path prediction](design/path-prediction.html). Two sources, asked in this order:

1. `source: "driven"`: earlier drives through this spot in this direction, from `km_pruned`, of the devices the caller is granted (`authorizeDevices`); see `queryPassTracks` in `storage/passes.ts` and `drivenWay.ts`.
2. `source: "statistics"`: the walk through `km_h3_agg` (`bp_predict_path.py`, proxied), when no such drive exists or reading them takes over a second. It always reads `km_h3_agg`, also in heavy mode: `km_h3_stats` is per device and would only follow roads that device has driven.

Where the walk through the statistics finds no cell ahead and earlier passes jumped from there ([Jumps](#jumps-through-tunnels)), it goes straight to their exit at their median speed.

`speed` (km/h) sets the pace at the start; without it the pace of the past is used. `horizon` is seconds (default 120, clamped 10–300). `reach` is metres (default 0, max 5000): a driven way goes at least that far where the earlier drives do, however long that takes; the statistics walk by time and ignore it. `trail` is the car's own way so far, `lon,lat` joined by `;`, newest first, at most 40 points: it gives the direction before `course` does, and keeps drives from the road beside out. `device` (`serverId:deviceId`) names the car, whose own drives count more; it grants nothing.

Response: `{source, segments: [{lon, lat, speed_kmh, heading, t_s}], horizon_s, requested_horizon_s, complete}`; `t_s` is the cumulative offset, `complete` is false when the way stops short of the requested horizon. A driven answer adds `share` per segment (of the earlier drives, how many went on to there), `passes` (drives it rests on), `branches: [{at, share, segments}]` (at most 2 other ways, `at` the index in `segments` where they part) and `ends: [{lon, lat, share}]` (where drives stood or turned back; the line stops once more than half have). The statistics add `n` and `flow_heading` per segment and `tiles_loaded`.

The page holds an answer rather than polling: `future_path.js` cuts off what is behind the car and asks again when the car leaves a driven way, half of its horizon is used up, a fork is decided, or less way is left than a shown route strip wants ([Path prediction](design/path-prediction.html)); the statistics are asked every 50 m. A car that stands gets no forecast.

### Route Stats

**Path:** `POST /api/route-stats` with `{coords: [[lon,lat],…], mode: "speed"|"fold", hour?, fold?, tz?, accel?, hour_fallback?}` → `bp_route_stats.py`. Backs the "Route analysis" tool (`/insights/route-analysis`) and "Live delta" (`/insights/live-delta`). The route geometry is unrolled to one entry per **distinct res-12 cell** at its first entry point; consecutive vertices are bridged with `h3.grid_path_cells` so the cell sequence has no gaps (unlike route-eta, which samples vertices only), and each segment's distance is split equally over its path cells. A cell's `cum_km` is the middle of its stretch, from where the route enters it to where it enters the next cell, so a chart drawing the cell centred on it lines up with a trace drawn by distance.

- **`mode=speed`**: speed distribution × distance: per route position, merge the `km_h3_agg` t-digests of that exact cell (direction filtered to the route-bearing pair; optional `hour` 0–23 slices `hour_of_day`) and evaluate the merged CDF at 2 km/h edges 0–190. Merging digests is distribution-safe where folding stored bins is not; `t_digest_state IS NULL` rows are excluded, gate `Σn ≥ 10` per position. A position below the gate in its own cell is read from its ring-1 neighbours and marked `pooled: true`, as in [Cell Stats](#cell-stats). Response: `{edges, n_floor, cells_total, cells_matched, positions: [{pos, cum_km, n, t, cdf}]}`. Speed-mode flags, off by default (the response is then unchanged):
  - Positions below the gate inside a stretch earlier passes jumped ([Jumps](#jumps-through-tunnels)) come with `jump: true`: `cdf` over the passes' speeds through the whole stretch, `n` = `t` = passes, `sum_speed / t` their median.
  - `accel: true` adds `accel_edges` (−8…+8 m/s², 0.5 steps) and per position `acdf`, the merged signed-acceleration digest (`a_digest_state`, same rows as the speed digest) at those edges, null where no row has one, and `sum_speed`: `sum_speed / t` is the exact time-weighted mean speed (the CDF's 2 km/h bucket midpoints read 2.3 % fast over a 539-cell corridor).
  - `hour_fallback: true` with `hour`: the hour slice only where the cell itself has `Σn ≥ 30` in it (`/api/query`'s tier-2 floor, rows marked `hour: true`), the all-hours read (own cell, then ring-1 neighbours) everywhere else. `hour_of_day` is UTC.
- **`mode=fold`**: occupancy folded onto a clock face, straight from `km_pruned`, opted-in devices only (`h3_enabled AND NOT disabled`, the ingestor's filter) (fold-at-build: a stored hour bin cannot be folded after the fact): rows join per cell via `ST_Intersects` with the cell boundary polygon, moving-only (≥ 5 km/h), course within ±90° of the route bearing at that cell, fixtime folded by `fold`: `hour` (default) the 3600 s clock face in 15 s bins (240); `day` the local day in 900 s bins (96); `week` the local ISO week in 3600 s bins (168). `day` and `week` cut on the IANA zone `tz` (default `UTC`, unknown → 400). Weight = `skipped_points + 1`: `km_pruned` is decimated and each kept row stands for that many source fixes, their times collapse onto the kept fixtime, a ≤ keepalive-interval smear, acceptable at 15 s bins. Response: `{fold, tz, bin_s, n_bins, min_kmh, cells_total, cells_matched, positions: [{pos, cum_km, w, bins}]}`.

Per-request cell caps: `MAX_SPEED_CELLS = 20000`, `MAX_FOLD_CELLS = 8000` (~150 km route at fold), over-cap → 400. They bound one request's index-probe count (measured on `km_pruned`: 2576 fold cells → 668 ms, 3029 speed cells → 482 ms), not a known cliff.

### Jumps through tunnels

Where positions are lost for a kilometre and more the cells book nothing. `km_h3_jumps` holds one row per pass: entry and exit as res-12 cells, the seconds and metres between them, written by the ingestor per device (`km_h3_jumps_set`, `ingestor.sql`, which states the rule: a `gap` segment of 1 km and more, 15 min at most, positions at most 30 s apart before it; a tracker that holds its place in the tunnel counts from the first fix at that place). Entry and exit of a pass must lie within 500 m of the hole's ends (`speed_lookup.jump_over`); with 5 or more passes in the current UTC hour only those count. Three readers: route-eta, route-stats and the walk of predict-path.

Why a list and only for long holes: leaving one pass out on simulated drives, the other passes miss a stretch over 1 km by 7 s in the median (the drive's own mean speed: 16 s), under 1 km by 3 s (the neighbours' speed: 1 s).

### Route Cells

**Path:** `POST /api/route-cells` with `{coords: [[lon,lat],…]}` → `bp_route_stats.py`. The geometry half of route-stats: the same `unroll_route` (same distinct-cell sequence, bridging and `cum_km`) and the same speed-mode cap (`MAX_SPEED_CELLS`); the database only for the cells' direction bins.

**Response:** `{cells_total, positions: [{pos, cum_km, key}]}`. `key` = `"<res-12 H3 index as decimal integer>:<dbin_a>:<dbin_b>"`, where the two direction bins are the route bearing's bin and the nearer neighbouring bin, in that cell's own bins; it is the key `cell-stats` takes.

**Errors:** 400 for non-JSON, fewer than 2 coords, a route with no cells (every step under 0.1 m, `Route too short`) or over the cap.

The split exists because a (cell, direction pair) answer does not depend on the route that asked for it: a client holds distributions by key, asks this on every rebuild, and fetches only the keys it lacks from `cell-stats`.

### Cell Stats

**Path:** `POST /api/cell-stats` with `{keys: ["cell:dbin_a:dbin_b", …], hour?}` → `bp_route_stats.py`. The distribution half of route-stats, no geometry: the merged `km_h3_agg` speed t-digest per key, summed over the two direction bins (`t_digest_state IS NULL` rows excluded). `hour` is an integer 0–23 slicing `hour_of_day` (UTC); omitted = all hours.

**Response:** `{edges, n_floor, requested, matched, stats: {<key>: {n, t, cdf, pooled?}}}`. `edges` are the CDF probe points (2 km/h steps, same as route-stats speed mode); `cdf[i]` is the merged CDF at `edges[i]`; `n_floor` = 10.

- A key below `n_floor` in its own cell is re-read from its six ring-1 neighbours (same direction pair, their bins taken into the cell's by `km_dir_map`, floor `T4` in `stats.py`) and returned with `pooled: true`.
- A key short in both is **absent** from `stats`. That is the `n_floor` cut; it is an answer in itself and a client can cache it like a hit.

**Errors:** 400 for non-JSON, `keys` not a non-empty array, more than `MAX_SPEED_CELLS` keys, a key that is not three integers joined by `:`, or `hour` outside 0–23.

---

## Trip Replay

**Path:** `GET /api/trip-replay/{deviceId}?from=&to=&zoom=&server=&bbox=`

**Auth:** Session + device authorisation (403 if the device is not in the caller's authorised list). Optional `?server=` qualifies the device; without it the first authorised server carrying that id is used, deterministic, and never merges two servers' trajectories into one trip.

Returns ordered positions for one device over a time window, used by the replay scrubber. Reads `km_pruned` with the **same** `d_log2 >= level` predicate as the MVT path, the level resolved from `km_tiers` for `zoom` (default 14). `from` and `to` are required (400). Extras over the MVT query:

- the range's true **first and last fixes are always included** regardless of LOD; at coarse levels the real trip endpoints usually carry a low `d_log2` (they survived only the fine tiers) and would be dropped, starting the overview/playhead mid-trip;
- without `bbox`, points of finer levels that hold the timing are added, so that a stop does not play back as a slow creep (`storage/wayPoints.ts`);
- `(0, 0)` positions are excluded.

With `bbox=west,south,east,north` (four finite numbers, else 400) the answer is a viewport patch: an exact-geometry filter, no first/last anchors and no live tail. Both modes are capped (10 000 rows without `bbox`, 60 000 with); over the cap the query steps two tiers coarser until it fits, and `metadata.detail` reports the tier achieved. When `to` reaches now (within 60 s) the answer is extended past the pruned front by the live tail (`queryLiveTail`, then recent positions straight from Traccar).

**Response:** JSON `{ metadata: { layer, detail, pointCount, distanceKm }, positions: [{ ts, lat, lng, speed, course, alt }] }`, ordered by `fixtime`; `ts` is epoch ms; speed is converted to km/h (`speed * 1.852`) here, unlike the MVT layer. `distanceKm` is the drive list's figure where the window is a drive, else the full-detail chord sum over the window, computed only for a no-`bbox` request at `zoom` ≤ 6, else null.

**Caching:** `Cache-Control: private, max-age=60`; `no-store` when the live tail applies.

### Extent

**Path:** `GET /api/trip-replay/{deviceId}/extent?at=&gap_s=&server=&quality=`, the `[from, to]` of the trip containing an instant; the point-route click names an instant, not a window.

**Auth:** Same path as the track endpoint above: session + `authorizeDevices()`, 401 when authorisation fails, 403 when the device is not granted, `?server=` qualifies the device the same way.

| Param     | Default                                 | Description                                                    |
| --------- | --------------------------------------- | -------------------------------------------------------------- |
| `at`      | required                                | ISO 8601 instant; missing or unparsable → 400                  |
| `gap_s`   | `webservice.trip_gap_min` (900 s)       | Silence in seconds that ends a trip; integer 1–21600, else 400 |
| `server`  | first authorised server carrying the id | Disambiguates the device                                       |
| `quality` |                                         | `0` leaves `quality` out of the response                       |

**Algorithm:** at the default `gap_s` the answer is the drive of the Drives list around `at` (`queryDriveAt`, `docs/design/drives.md`), and `stats` carries that drive's distance, duration and top speed. The run described next is found first, and is the answer where the list has no drive there or `gap_s` differs. It walks out from `at` over `km_pruned` at full detail (every `d_log2`) to the first gap longer than `gap_s` on each side; the returned `from`/`to` are the first and last fix of that run that is not a dwell bead (the run's own edges when it holds beads only). Full detail is the point: a parked device emits only dwell beads (`t_log2`), so it reads as the silence it is, whereas resolving the extent from an LOD tier would depend on how much ground the device covered. The scan opens at ±6 h around `at` and widens to ±24 h, then ±72 h, only while a side is unresolved (`EXTENT_SPAN_STEPS_H`, `storage/kalamapsDb.ts`). If `at` itself falls in a silence the SQL returns the run that ended before it; the route does not guard or flag this.

**Response:** `{extent: {from, to, truncated}, stats, quality}`, `from`/`to` ISO 8601. `truncated: true` = the run was still going at the edge of the widest scan, so `[from, to]` is a floor. No fixes within ±6 h of `at` → `{extent: null, stats: null}` (no `quality` key). The totals ride along with the extent because anything measured off the drawn track changes with the zoom.

- `stats` = `{points, distanceKm, durationS, movingS, maxKmh, avgKmh, avgMovingKmh}` over `[from, to]` inclusive at full detail, or `null` below 2 fixes. Distance is the chord sum over every kept row; `movingS` sums the gap ending at each fix at ≥ 3 km/h (no gap cap), bounded over 2 s by twice the chord's time at that speed (`movingGap`); `avgMovingKmh` = distance / `movingS`. `(0, 0)` rows are excluded.
- `quality` = `{fixes, gaps, gapS, gapShare, longestGapS, scatterP90M, offsetP50M, offsetP90M}` (`storage/tripQuality.ts`), or `null` below 2 fixes. A gap is a step of at least 30 s and 10× the trip's median step that also covers at least 200 m; `gapShare` is the share of chord distance inside gaps (0–1). `scatterP90M` = p90 distance (m) of a fix from the chord of its neighbours, over steps of at most 5 s (null when none qualify). `offsetP50M`/`offsetP90M` = lateral distance (m) from the centroid of other traversals within about 25 m heading within ±30°, over a strided sample (target 200) of fixes above 20 km/h, reading at most 150 corridor points per fix and needing at least 10 (null where no corridor is known). The corridor is built from every device's `km_pruned` rows, not only the caller's grants; only the aggregate distances leave the server. Warning thresholds are client-side (`src/lib/utils/tripQuality.ts`).

**Caching:** none set, unlike the track endpoint.

**Quality alone:** `GET /api/trip-replay/{deviceId}/quality?from=&to=&server=` → `{quality}`, the same object for a window `/extent` answered (at most 144 h), same grant check. The drive card asks it beside the track. Not open to API keys: `/extent` answers them the same.

### Drives list

**Path:** `GET /api/drives?device=&from=&to=[&tz=]`, the drives that **start** in `[from, to)`, newest first: `{drives}`. Auth: `requireDeviceParam`. `from`/`to` are ISO 8601, `from < to`, else 400; any range, the kept figures being read in pieces. What a drive is: [Drives](design/drives.html).

### Passes

**Path:** `GET /api/passes?lng=&lat=&from=&to=[&radius_m=&limit=&offset=&device_ids=&tz=]`, every drive that passed within `radius_m` (default 15, at most 100) of a spot, one per device and run, newest first: `{total, passes}`, each with the whole `drive` it belongs to (or null). `from`, `to`, `lng`, `lat` are required; `limit` 1–200 (default 50). Scope as MVT (`authorizeDevices`).

### Vehicle

**Path:** `GET /api/vehicle?device=&from=&to=[&tz=]`, the OBD figures of a window of at most 60 days: per local day, the refuels and the latest known state. `obd: false` = the device sends no CAN data. Auth: `requireDeviceParam`.

### Drive stats

**Path:** `GET /api/drives/stats?device=&from=&to=`, the `stats` object of Extent for exactly this window (`queryWindowStats`: the list's figures where the window is a drive), for a drive whose window is already known (the picture, `design/drive-picture.md`).

**Auth:** `requireDeviceParam`. `from`/`to` are ISO 8601, `from <= to`, at most 72 h apart, else 400.

**Response:** `{stats}`, `null` below 2 fixes.

### Drive series

**Path:** `GET /api/drives/series?device=&from=&to=[&more=1|&only=alarms]`, one drive of at most 24 h as columns, for the Drive view (`queryDriveSeries`). Auth, `from` and `to` as for Drive stats.

`t` (epoch ms), `kmh`, and one column per row of `DRIVE_ROWS` (`shared/engineAttrs.ts`, the one list of names, units and attributes) that any position has a value for: `height` (m, the position's altitude; left out when 0 throughout, and otherwise a 0 is null where the known heights beside it lie more than 50 m from 0, the value a tracker sends for none: `shared/height.ts`, also the share page's chart and the drive picture), `heartRate`, `cadence`, `watts`, `temperature` (attribute `temp1`), the engine channels and `ignition`. `others` names the other numeric attributes (at most 64); `more=1` adds `more: {name: column}` for them.

Every `km_positions` row of the window that is not `is_spike`, one per fix time; a `km_pruned` row only where its raw row (same id) is gone. The pruner keeps a point for its place, not for its values, so the archive alone would miss peaks. Where only the archive is left and it has value notes (`km_pruned.att_compressed`, [contracts](design/contracts.md)), each noted value is a point of its own at its own time, with `note: 1` in that column and every other value null; those nulls are not a silence. `event` and `alarm` notes are left out of the columns, and so is a note whose raw fix is still there.

`alarms` (only where there are any; `only=alarms` answers it alone) is one `{t, alarm, kmh, lat, lon}` per alarm: successive fixes carrying the same name are one, and the `alarm` notes count, with `noted: true` and speed and place read between the stored fixes around them (null across a silence).

### Drive export

**Path:** `GET /api/drives/export?device=&from=&to=&times=&speed=&height=&name=&other=`, the window as a GPX 1.1 file, streamed (`streamDriveGpx`). Auth, `from` and `to` as for Drive stats.

| Param    | Default | Description                                                                                                                                                                                                                                |
| -------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `times`  | on      | `0` leaves out `<time>` (the import reads no point without one)                                                                                                                                                                            |
| `speed`  | on      | `0` leaves out `<speed>`, `<course>` and `<accuracy>`                                                                                                                                                                                      |
| `height` | on      | `0` leaves out `<ele>`                                                                                                                                                                                                                     |
| `name`   | off     | `1` names the track after the device (`km_devices.name`) and leads the file name with it                                                                                                                                                   |
| `other`  | off     | `1` adds each stored attribute as an element of `<extensions>`: engine channels under the names of `ENGINE_ATTRS`, the rest as stored, a text marked `type="string"`; objects, arrays, nulls and names the point already uses are left out |

Every `km_positions` row of the window that is not `is_spike`; a `km_pruned` row only where its raw row (same id) is gone. `(0, 0)` is left out. A null is left out, never written as 0; a stored 0 is written, although Traccar stores 0 for an altitude a tracker did not send.

`<speed>` is m/s with no unit attribute, here and in the device export, as OsmAnd and Garmin's extension read it.

### Device export

**Path:** `GET /api/devices/[id]/export?serverId=&points=`, admin only, every position of one device as GPX (`streamDeviceGpx`), with the other values as `other=1` above. 409 for an unknown or deleted device.

| Param    | Default | Description                                                                                                                    |
| -------- | ------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `points` | `all`   | `all`: the rows the drive export takes and those marked `is_spike`, over the device's whole time; `thinned`: `km_pruned` alone |

`<metadata><desc>` says which of the two the file is, and from when to when raw positions are missing.

Both exports are one read (`readPositions`): windows that end a bounded number of rows further on, each a statement of its own, so there is no transaction over the download and rows that arrive during it may be included. The body is written only as fast as the client reads, and the read ends when the client goes away.

`GET /api/devices/[id]/export/figures?serverId=` answers `{all, thinned, gaps}`: the two counts (`{n, kind}`, estimates from the planner's statistics for a large device) and the stretches without raw positions (`{from, to}`, `null` for an open end). The stretches are found by looking at evenly spaced places of the device's time: one in the middle that is shorter than 1/200 of it can go unnoticed.

[Track import](#track-import) reads either file back. It takes numbers, booleans and marked texts; a file may hold at most 5 million points, 40 million values and 1 GB, less than the whole of a large device.

### Drive comparison, timeline and groove

All three take `device=serverId:deviceId` and authorise with `requireDeviceParam`.

- `GET /api/drives/compare?device=&from=&to=`: one drive of at most 24 h against the device's earlier passes of the same route, direction and pace; `null` when the drive has too few fixes.
- `GET /api/drives/timeline?device=[&tz=]`: `{today, days}`, `days` = `[local day, activity]` for every day of the history that has any. `activity` is a relative measure, not km.
- `POST /api/groove?device=` with `{anchors: [{t, lon, lat, h, m}], departed?}` (at most 2000, in time order; `t` epoch ms, `h` heading, `m` metres): the drive so far against the device's own earlier passes of that path. `departed: true` says the first anchor is a departure that was seen. `ahead` (optional, same shape) names anchors on the way ahead with the times expected there; the answer's `ahead` then holds the groove's clocks at them (`{m, q1S, medS, q3S, vals}`), from the newest 200 members, ending before the first one fewer than 5 still reach. A member goes on anchor by anchor, each step within three times the expected time since the last one it passed, at least 2 minutes.

---

## Stored observations

**Path:** `GET /api/observations?device=[&from=&to=&table=&reconstructed=1&every=&limit=&after=]`, NDJSON, every stored observation of one device as stored (`lib/server/observations.ts`). Auth: `requireDeviceParam`. Parameters, records, paging and a key's limits: [API and MCP](api.html).

- **Walk.** `timeWindows` (`lib/server/positionWindows.ts`, shared with the GPX exports): windows of about 2,000 rows per table, one statement each, no connection held between them. A window is read when the client has taken the one before.
- **One line or two.** A `km_pruned` row joins its raw row (same id) into one line only where time, place and every stored value agree; otherwise each table has its own line.
- PostgreSQL writes each line, so no value passes through a JavaScript number. `attributes` is the stored text; only line breaks between its tokens become spaces.

## Other Endpoints

Gated in `src/hooks.server.ts`: a request under `/api/` without a valid session (cookie `km_session` or `km_session_<port>`, [design](design/identity-and-access.md)) or access key (see [Access keys](#access-keys)) gets `401 {"error":"session_expired"}`, except `/api/health`, `/api/osmand` and `/api/share-tokens*` (own authentication). Beyond that, each entry names its own authorisation. The same file gzips JSON and protobuf responses over 1 KiB when the client accepts it; `application/octet-stream` (Heat) is left as is.

### Heat

**Path:** `GET /api/heat?device_ids=&t_start=&t_end=&zr=&x0=&y0=&w=&h=&tier=[&<setting>=…]`, backs the Heatmap overlay on `/map` (`src/lib/utils/heatLayer.ts`). Per-pixel line counts for one window of a global Web Mercator pixel grid (`512 · 2^zr` px across). Normalising and colouring are client-side (`src/lib/utils/heatColor.ts`). The overlay asks for 512 px blocks; a map tile is drawn from its own block, read with a margin, and the colour scales of the blocks around it.

**Auth:** Session + `authorizeDevices()`. Differs from MVT without a selection: an absent or empty `device_ids` returns an all-zero grid (200), not "all authorised". Only `serverId:deviceId` tokens count, those outside the grant are silently dropped; a non-empty value with no parseable token → 401 (not 400).

| Param                                                                  | Default         | Description                                                                                                                |
| ---------------------------------------------------------------------- | --------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `device_ids`                                                           | none            | CSV of `serverId:deviceId`                                                                                                 |
| `t_start`, `t_end`                                                     | required        | ISO 8601, inclusive; unparsable or `t_start > t_end` → 400                                                                 |
| `tier`                                                                 | required        | Integer `log2_m` of a `km_tiers` row (unknown → 400); reads `km_pruned` with `d_log2 >= tier`, so the page chooses the LOD |
| `zr`                                                                   | required        | Raster zoom, fractional (device pixels), 0 to `Z_MAX` (`src/lib/utils/heatGrid.ts`)                                        |
| `x0`, `y0`, `w`, `h`                                                   | required        | Integer pixel window on the grid at `zr`; `w`, `h` ≥ 1 and `w·h` ≤ 4096² else 400 `grid out of range`                      |
| `maxGapS`, `maxKmh`, `stepX`, `stopMs`, `stopWinS`, `stopR`, `jitterM` | `HEAT_DEFAULTS` | Filter and jitter overrides, numbers ≥ 0 (else 400); other params ignored                                                  |

**Filter and raster** (`src/lib/server/trackHeat.ts`, defaults and semantics in `HEAT_DEFAULTS` / `HeatSettings`):

- An activity ends at a step with an implied speed over `maxKmh` (250). A step up to `maxStepM` = `stepX` (4) × the tier's `distance_m`, at least 69.4 m, is drawn whatever its time gap. A longer step ends the activity unless the steps beside it bear it out: at the logger's cadence (at most 3× the shorter neighbouring step, where that is at most 75 s) by a change of motion of at most 3 m/s² to either side; at that cadence or within `maxGapS` (30 s) by one neighbour of half to twice its pace that does not lead straight back; or because the motion carries straight across it (similar speed and heading either side, at most 300 s and `bridgeM` = 16 × max(tier `distance_m`, 69.4 m) at the default `stepX`): a tunnel or a ferry.
- Stop filter: once the velocity averaged over `stopWinS` (60 s) falls below `stopMs` (0.5 m/s), later points within `stopR` (30 m) of the stop point are dropped.
- Jitter: a normal offset of sigma `jitterM` (default 0, off), drawn **per UTC day** (seeded by the day number), not per activity: an activity's first kept fix changes with tier and viewport, which moved the offset on every zoom.
- Each activity is drawn as a Bresenham path between consecutive fixes, +1 per pixel, clipped to the window, so neighbouring windows draw the same global pixels without overlap.
- Read margin (`heatMargin`, `src/lib/server/heatBlocks.ts`): the `km_pruned` read box is padded by `bridgeM` + `maxStepM`, at least 1500 m, converted to px: the longest bridged silence plus the step beside it that judges it. `(0, 0)` rows are excluded. Runs through `kmQueryLong` (30 s statement timeout).
- Counts are summed over time parts read and cached separately: the closed months, this month up to today (both cached, `HEAT_CACHE_MB`, default 128), and today live. A segment crossing a part boundary is dropped.
- Zoomed in, blocks share the rows read and the areas drawn for a minute (`HEAT_CELL_MB`, default 128; `HEAT_REGION_MB`, default 192), so the newest rows can take that long to show.

**Response:** `Content-Type: application/octet-stream`. Body = zlib-deflated (`deflateSync`) little-endian `uint16` array of `w·h` counts, row-major from `(x0, y0)`, saturating at 65535. No `Content-Encoding` header is sent, so the client caches the compressed bytes and inflates when it composes. `Cache-Control: private, max-age=3600`.

**`X-Heat-Cache`:** how each time part came: `hit`, `read` or `live`, joined with `+`.

**`X-Heat-Stats`:** JSON `{activities, points, stopped, rows, marginPx, dbMs, decodeMs, rasterMs, cache}` (the first three absent when every part came from the cache; `cache` = the block cache counters): activities drawn, points kept, points dropped by the stop filter, fixes read from `km_pruned` (margin included), the read margin in px, then wall-clock ms for the database read, the unpack + per-device time sort, and filter + jitter + raster.

### Pulse

**Path:** `GET /api/pulse?tz=&server=&device=&days=&parts=`, the activity summary behind `/insights`. Figures come from `km_pruned`; finished days are kept in `km_kept_days` ([Drives](design/drives.html), "Kept").

**Auth:** Session; does **not** use `authorizeDevices()` and takes no `device_ids`. Scope = the caller's grants (`getUserDeviceRefs`, admins `getAllDeviceRefs`), narrowed by `server` / `device`, never widened. `device` outside the scope → 403. No grants, or an empty scope after `server` → 200 with empty `days`/`devices` and null `from`/`to`/`today`; `tz` is the sanitised zone as on any other answer.

| Param    | Default           | Description                                                                                                                                                                                                                                                                                                                                                                                                                          |
| -------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `tz`     | server's own zone | IANA zone the day buckets are cut on; the client sends the browser's zone. An unknown name falls back to `UTC` silently                                                                                                                                                                                                                                                                                                              |
| `server` | all               | Restrict scope to one `server_id`                                                                                                                                                                                                                                                                                                                                                                                                    |
| `device` | all in scope      | `serverId:deviceId`, or a bare id (matches that id on every in-scope server). Present → `detail` is filled, for the first match only                                                                                                                                                                                                                                                                                                 |
| `days`   | 7                 | Local days ending today, from 1, back to 1970 at most; non-numeric → 7. The page asks for at most 31                                                                                                                                                                                                                                                                                                                                 |
| `parts`  | both              | Comma list of the optional `detail` parts to read: `speedBands`, `cellDiscovery`. Absent = both; present and empty = neither; an unknown name → 400. A part not asked for is `null` in `detail`, as a failed one is, and its query does not run. Only meaningful with `device`; `trips`, `series` and `tail` always load. The Pulse page sends the union of what its shown widgets need ([Pulse widgets](design/pulse-widgets.html)) |

**Window:** `from` = local midnight of (today − (`days` − 1)), `to` = local midnight of tomorrow, exclusive, so today is whole. Neither bound is a "now" instant.

**Response:** `{tz, from, to, today, days, devices, detail}`. `from`/`to` ISO 8601, `today` and `days[]` are `YYYY-MM-DD` labels in `tz`, oldest first. `devices` = `[{key, serverId, deviceId, byDay}]`, `key` = `serverId:deviceId` (a device id is unique only within a server, so rows are keyed on the pair). `byDay` rows: `{serverId, deviceId, day, distanceM, movingS, trips, rows, lastFixMs}`. Days without rows are absent from `byDay` but present in `days`. Without `device`, `byDay` rows hold only `day`, `distanceM`, `rows`, `lastFixMs` (next to `serverId`, `deviceId`): the All devices list shows nothing else, and the trip numbering behind `trips` is the costly part of the read over every device.

| Field       | Meaning                                                                                                                                                                                                                                                                                                                                                           |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `distanceM` | Sum of `distanceM` of the drives that start on the day, 0 without one ([what counts as driven](design/drives.html))                                                                                                                                                                                                                                               |
| `movingS`   | Seconds of fix gaps shorter than `webservice.trip_gap_min` (15 min) that end at a fix of ≥ 3 km/h, a gap over 2 s at most twice the chord's time at that speed                                                                                                                                                                                                    |
| `trips`     | Drives ([cut as here](design/drives.html)), counted on their **start** day. A run counts only if one of its fixes lies ≥ `webservice.min_trip_m` (200 m) from its first fix that is not a dwell bead (`MIN_TRIP_EXTENT_M`, `src/lib/shared/trips.ts`); path length and speed both fail at a fixed place, where an indoor phone drifts and wakes with speed spikes |
| `rows`      | `km_pruned` rows behind the day                                                                                                                                                                                                                                                                                                                                   |
| `lastFixMs` | Epoch ms of the day's newest fix                                                                                                                                                                                                                                                                                                                                  |

`rows` and `movingS` belong to the day of a segment's **earlier** fix; distance and `trips` to the day the drive starts, so a drive over midnight stays whole. `series` holds the drives' segments only.

**`detail`** (only with `device`, else `null`): `{trips, series, speedBands, cellDiscovery, tail}`.

- `trips`: `[{day, startedAt, endedAt, durationS, distanceM, maxKmh}]`, epoch ms, earliest first, same gate as `byDay.trips`. Where a drive starts and ends: `docs/design/drives.md`. `distanceM` leaves out the chord from the previous run's last fix into the trip (it spans the silence that opened the run); the trips of a day sum to `byDay.distanceM`. `maxKmh` ignores fixes with accuracy over 20 m.
- `series`: `[[bucket start epoch ms, metres]]`, 5-minute buckets keyed on the segment's first fix; empty buckets are absent.
- `speedBands`: `[{label, seconds}]` for 0–10, 10–30, 30–60, 60–90, 90+ km/h (`SPEED_BANDS`, `src/lib/utils/speedBands.ts`, the same boundaries the tile renders). Same moving rule as `movingS`, so time below 3 km/h is in no band. `null` when not in `parts`.
- `cellDiscovery`: `{newToday, newRange, prevRange, totalEver}`, distinct **res-9** H3 cells first logged in the period, set-diffed at read time against earlier days from `km_device_hour_cells` (written by the fuposta statistics ingest in the same transaction as the statistics: the cells of the hour's beads and the cells its moving segments cross; this route only reads it). The period follows `days`: today back to (today − (`days` − 1)), compared against the equally long window just before it. `null` when not in `parts`.
- `tail`: `[[epoch ms, lon, lat, km/h]]`, the stretch the pruner has not reached: the device's last `km_pruned` row followed by every non-spike `km_positions` row after it. Empty when that last pruned row is older than 2 h (`TAIL_MAX_H`).

**Gotcha, day labels:** `day` is `((fixtime AT TIME ZONE 'UTC') AT TIME ZONE tz)::date`: `fixtime` is naive UTC, so it is first marked as UTC, then shown in `tz`. `km_device_hour_cells.day` is a UTC date and is compared against the local `today` label, so `newToday` covers a UTC day around local midnight.

### Review

`GET /api/review?device=serverId:deviceId&period=start/end[&tz=]` (`start`, `end`: ISO instants as the app writes a range, or days `YYYY-MM-DD`; their local days count): the figures of the range, the range before (`before`: a month before a month, a year before a year, else as many days; null for the whole record and unless the records cover it whole; a running range is compared to the same day and time), `whole` (the range holds the whole record; `from` is then its first day), every day with data, moving seconds per local hour for weekdays and weekends, the usual place (`usualPlace`), and `stays`: where the device stood between drives (`arrived`, `left`, the arriving `drive`, `until`, `lengthS`, `insideS` for the part inside the range; null where an end is not on record; a `running` stay ends at the newest position, not now).

The page reads the ways as Replay does, from `/api/trip-replay/<id>` through `LodTrackLoader`: the skeleton of the period as a box round the world, then patches for what the map or a picture shows.

It is open to access keys; the MCP tools `review` and `time_at_places` read it. Decisions: [Review](design/review.html).

### Pulse routine

**Path:** `GET /api/pulse/routine?device=&tz=&server=&days=`, the four "about you" cards on `/insights` (routine, by time of day, trips vs usual, usual places). Its own request, sent only while a shown widget needs `routine`: the multi-week trip query must not hold up `/api/pulse`. `days` is the page's chosen range, the default 7, capped at 31.

**Auth:** same scope rule as `/api/pulse`. `device` is required (400); outside the scope, or an empty scope, → 403 (not the empty 200 of `/api/pulse`). A query error → 500.

**Windows:** W = the chosen range, `days` local days ending today (both bounds local midnights, as on `/api/pulse`); B = the 56 days before the range starts. `tz` only places the hour rows in the four local time-of-day blocks.

**Reads:** `km_device_hour_cells` rows with at least one cell reaching 119 days back from the range start (the usual range scores the 8 earlier 7-day weeks against their own 56 days), and the `/api/pulse` trip query over `km_pruned` across the range plus the 56 days before it. A device without H3 statistics has no hour rows, so its scores read thin while its trips still count. The maths is `src/lib/utils/pulseRoutine.ts`.

**Response:** `{routine, blocks, hourly, trips, thin, places}`.

| Field     | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `routine` | `{score, hoursW, hoursB, usualHours, range}`. `score` = 1 − base-2 Jensen-Shannon divergence between W's and B's time share over res-9 cells, 0..1. Each logged hour counts 1, split evenly over its cells, so a driving hour does not outweigh a home hour. Null when W has under 10 logged hours or under half the usual weekly hours, or B has under 80. `range` = `{min, median, max, n}` of the same score for the 8 earlier weeks, null when none scored                    |
| `blocks`  | The score per local block 0–6, 6–12, 12–18, 18–24, with `possible` = block hours × the range's days. Its own thin rule: in the block W ≥ 5 h and ≥ half the block's usual weekly hours, B ≥ 1 h; the 80 h baseline rule does not apply                                                                                                                                                                                                                                            |
| `hourly`  | `{days, scores, unscored}`: `days` = the range's local day labels, oldest first; `scores[day][hour]` = 1 − JSD between that single logged hour's cells and B's cells for the same local hour of day. Null (never 0) when the hour has no row or no cells, or B holds under 5 hours for that hour of day. `unscored`: `[day index, hour]` for the latter, the logged hours that have no usual yet, so the card does not show them as not logged                                    |
| `trips`   | `{countW, usualPerWeek, medianKmW, medianKmB, binsW, binsB, pointsW, pointsB}`, bins < 1, 1–3, 3–10, 10–30, 30–100, 100+ km; `usualPerWeek` and `binsB` are B ÷ 8 (per week); the B figures are null when `thin`. `pointsW` = `[hour, km, day]` per range trip, `pointsB` = `[hour, km]` per baseline trip: `hour` is the local start as a fractional hour 0..24 (device time zone), `km` rounded to 0.1 and clamped to 0.1 (log axis), `day` the local day label; no coordinates |
| `thin`    | B has under 80 logged hours: no usual to compare against                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `places`  | `{size, visited, top}`: the cells holding 90 % of B's time, how many W visited, the top two shares. Null when `thin`                                                                                                                                                                                                                                                                                                                                                              |

### Pulse places

**Path:** `GET /api/pulse/places?device=&tz=&server=&days=`, the new ground of the places widget (`places-map`). Parsing, scope rule and errors are `/api/pulse/routine`'s. The widget's places and drives are not here: it reads `/api/places/stays` for the last year, `/api/places/dismissed`, `/api/drives` for the range and one `/api/trip-replay` track over its drives ([design](design/pulse-widgets.html), "Places map").

**Response:** `{newCells, newPrev, totalEver}`. `newCells` = hex ids of the cells whose first-ever day for the device falls in W (the range), `newPrev` = the count first seen in the equally long window before W, `totalEver` = distinct cells ever logged; all three from `queryPulseNewGround`, the same `first_seen` pass as `cellDiscovery` in `/api/pulse`, and `today` = the local day of the request. The widget outlines `newCells`, labels them with their summed `cellArea` and puts `totalEver` × 0.105 km² (mean res-9 area) in the label's title.

### Live Bridge

**Path:** `GET /api/live-bridge[?from=<epoch ms>&device=<server:id>]`. The recent positions the map is blind to: on load, newer than the pruned/MVT layer and older than the first live WebSocket frame; after a socket loss, a hidden page or going offline, the fixes sent while the page was away. Seeds the client's live trail. The client's callers are the fly-by feed of Route analysis and Live delta (`src/lib/utils/liveFollow.ts`: `device` = the followed one, `from` = the newest fix its engine holds minus `OVERLAP_MS`, none when it holds nothing; asked on opening either page, on a device change and on switching the live source on) and `src/lib/utils/live/liveBackfill.ts`: no `from` on load, then on the socket opening again, the page showing again or coming online, `from` = the newest `fixTime` the socket had delivered when the gap opened, minus `OVERLAP_MS` (60 s). A gap's answer also gives the live icons the way they missed (`fillMotion`, live-position.md).

**Auth:** Session + device filter through `allowedDeviceIds` (`src/lib/shared/relayDb.ts`: `km_device_access` allow minus block; admins unfiltered), the same resolver and filter as the WebSocket relay; not `authorizeDevices()`. The upstream Traccar is the viewer's login provenance (the enabled `km_connections` row whose `oidc_issuer` matches), else the sole enabled connection with a service token; with several and no match there is no upstream and the answer holds push devices only, with `serverId: null`. The service token never leaves the server. Push devices are filtered by the same `allowedDeviceIds`, per `server_id`, as the push relay does.

**`device`:** only that device, Traccar or push. A value that is not a `server:id` key, or names a device the viewer may not see, gives no positions with status 200.

**Data:** window `[max(from, now - 60 min), now]`; without `from`, or with one that is not a number, the last 10 minutes; a `from` after now gives an empty window (`bridgeWindow`, `src/lib/shared/liveTrail.ts`). The 60 min cap is `LIVE_TRAIL_MAX_AGE_MS`, the longest the map trail keeps a point: above 5 moving devices the map shortens it (`trailAgeMs`, down to 1 min), so that the trails do not cover the map, while this window does not change. Devices = the viewer's set ∩ `km_devices.last_fixtime` inside the window. `last_fixtime` is Traccar's `lastUpdate`, refreshed by the device poller (`src/lib/server/devicePoller.ts`, cadence `DEVICE_POLL_MS`), so the filter lags the live edge by up to that interval. Traccar devices' positions come **straight from Traccar** (`/positions?deviceId=&from=&to=`, bounded by `from`/`to`, never `limit`; read in batches of 8 devices), not from `km_positions`/`km_pruned`, so a loader/pruner gap cannot blank the trail.

**Push devices** (`km_devices.source <> 'traccar'` on a `server_id` without an enabled data source, the relay's push devices) have no upstream: `km_positions`, written on receipt, is their source. Same window and `last_fixtime` filter, `is_spike IS NOT TRUE`, at most one fix per second and device (the newest of that second). No database writes.

**Response:** `{serverId, positions}`. `positions` = flat list across devices, ascending `fixTime`: `{serverId?, deviceId, latitude, longitude, fixTime, speed, altitude}`, `serverId` present only when it is not the answer's `serverId` (the client reads `position.serverId ?? serverId`), `fixTime` and `altitude` as Traccar sends them (`altitude` absent when Traccar omits it), `speed` in **knots**; a position without `speed` is returned as `0`. A per-device upstream failure drops that device's positions, and the route still answers 200. If one source (Traccar or push) fails as a whole, the other's positions are still sent; with none to send, the request fails. No `Cache-Control`.

### Last known positions

**Path:** the first frames of the session socket `/ws/traccar` (`latestStoredPositions`, `src/lib/shared/relayDb.ts`; `pushInitialFrames`, `src/lib/shared/pushRelay.ts`), with or without an upstream: the newest stored fix, with its attributes, of every device the viewer may see (`allowedDeviceIds` per `server_id`; a deleted device has no `km_devices` row), from `km_positions`, else `km_pruned`, without spikes and (0,0), one frame per server. A push device also gets its state (`devices`: name, status, lastUpdate); of any other device only the position, its state being the upstream's to say.

A position that no live feed stands behind (not an enabled push device, or tracks from a file) carries `stored: true`. The client has one rule (`src/lib/utils/live/traccar_ws.ts`): a live position always takes the place of a stored one, a stored one never that of a live one. No fix times are compared, and none is too far ahead: a tracker's clock or time zone can be hours off. A stored position places the marker, the card and the follow; it is not fed to the fly-by engine, and it shows no gauges (`followedLive`, `src/lib/stores/deviceInfo.ts`: nor does a device whose status is `offline` or `unknown`). A device that joins an open page's list makes it open the socket anew for these frames. A share link without a connection reads the same query for its one device, cut to the link's window.

### Device list changes

Open pages ask `GET /api/devices` again when the tab shows, when the live socket is back and on the relay's frame `{"devicesChanged":true}` (every session socket, no device data), at most once every 5 s (`src/lib/utils/live/deviceList.ts`). The layout data is reloaded only when the list differs. A page without a live socket hears of a change only when its tab shows. Changes made outside the web service (loader) send no frame. A session's `GET /api/devices` marks what the user hid with `hidden: true` (never a key's), and a `deviceLooks` write that changes the hidden set sends the same frame.

### Device Details

**Path:** `GET /api/devices/details`, no parameters. Load-time snapshot of the live state the map sidebar shows beside the name. The WebSocket relay carries only changes, so a device silent for the whole session would otherwise stay blank; the client store merges this snapshot with the WebSocket patches.

**Auth:** Session + `allowedDeviceIds`, upstream resolved as for Live Bridge (admins see every device Traccar returns, not just `km_devices` rows). No upstream → `{serverId: null, devices: [], phones}`. The answer is tagged with `serverId` and the client applies it only to that server's devices.

**Data:** two upstream reads with the service token: `/devices` (the registry) and `/positions` **with no parameters**, which is Traccar's latest-position-per-device read: one row per device, no `limit`, no range.

**Response:** `{serverId, devices: [{deviceId, status, lastUpdate, uniqueId, fixTime, battery, charging, supplyVolts, ignition}], phones}`. `status` = Traccar's, `unknown` when absent; `lastUpdate` ISO 8601 or null (Traccar's receive clock); `uniqueId` is passed through or null; name, category and the other [details](#device-details-kept-here) come with the device list, not from here. From the last position's attributes: `battery` = `batteryLevel` (percent), `charging` = `charge`, `supplyVolts` = `power` (volts; for a hardwired Teltonika/OBD tracker this is the lead battery, whereas its own `battery` attribute is the backup cell), `ignition`; each null when absent or of the wrong type. An upstream failure degrades to an empty read (logged), not an error status: `/devices` failing yields `devices: []`, `/positions` failing yields null battery fields. No `Cache-Control`.

**Power readout:** not every fix carries these four, so the client (`stores/deviceInfo.ts`) keeps for each the value of the newest fix that had it, from the snapshot and the live frames of any source, and an older or empty one never replaces it. A phone that sends straight here has no upstream: `phones: [{serverId, deviceId, values: {<attribute>: {value, at}}}]` gives per attribute its newest stored one (newest 2000 rows, `queryStoredPower`), read here once per page rather than with each socket's first frames.

### Device details kept here

A device has `name`, a column of `km_devices`, and `phone`, `model`, `contact`, `category` and `note`, keys of its `attributes` (jsonb, an empty field without a key), all listed once in `src/lib/shared/deviceFields.ts` (label, kind, length, whether Traccar has the field, whether it is personal). A further field is a line there. `GET /api/devices` carries them (absent when empty) with `edited`, the fields changed here (an access key gets no personal field, so neither `phone`, `contact`, `note`, and no `edited`); `attributes` as a whole is in no answer; every reader takes them from the table, and the relay takes `name` and these out of Traccar's device frames.

**Sync** (`upsertDevices`: device poller, connection Sync, OIDC login, user import): writes each field Traccar has, at first sight and every time after, unless it is in `attributes.edited` or the device's `source` is not `traccar`; other keys of `attributes` stay. A blank Traccar value empties the field (a missing name becomes `Device <id>`), a longer one is cut to the field's length. `note` is never synced.

**Path:** `PATCH /api/devices/[id]/details` `{serverId, name?, category?, model?, phone?, contact?, note?, reset?}`, admin only, audited, no access keys. `""` or null empties a field, not the name. A synced device records each field whose value changes in `attributes.edited`. `reset` lists fields given back to the sync; the device is then read from its connection at once (`/devices?id=`), else filled at the next sync. 400 for a bad value, 404 for no device. Response `{ok, serverId, deviceId, values, edited}`.

### Device Coverage

**Path:** `PUT /api/devices/{id}/coverage` with `{serverId, mode}`, `mode` ∈ `all` | `window` | `disabled`. `{id}` is the Traccar device id, an integer (else 400); `serverId` (the `km_connections` slug, string, required, else 400) qualifies it. The API for the coverage demand.

**Auth:** Session + `requireAdmin` (403 `Admin only`).

| `mode`     | `km_devices` effect                                                                                                                                                           |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `all`      | `disabled = false`, `coverage_window = NULL` (full history; triggers a full-history backfill)                                                                                 |
| `window`   | `disabled = false`, `coverage_window` = `loader.coverage_window_days` days (default 180), baked in at set time; changing the setting later does not touch devices already set |
| `disabled` | `disabled = true`: not loaded any more, stored rows stay; `coverage_window` is left as it was                                                                                 |

**Response:** `{ok: true, coverage: <mode>}`; an invalid `mode` → 400. The write is a declarative demand: no job is queued, the loader and pruner reconcile to it on their next tick. Each call writes a `device-coverage-update` row to `km_audit` (target `device:<serverId>:<id>`, detail `{mode}`). An unknown `(serverId, id)` updates no row and still answers `ok` (`setCoverage` does not check the row count).

Settings > Stored data asks, and the answer is held, before `window` and `disabled`, for one device as for several; `all` is a plain click. The question says what cannot be had again where a device is not from Traccar. The endpoint does not ask. What cannot be undone: the loader trims a window device's `km_positions` below the window once the pruner has archived it, also for a device that is not from Traccar (an OsmAnd phone, an import), and nothing loads those raw rows again; `km_pruned` stays. A `disabled` phone's fixes are refused at `/api/osmand` with a 4xx.

### Places

`GET /api/places` (session or key) answers `{places: [{id, name, icon, lat, lon, radiusM}]}`, the caller's own. Session only: `POST /api/places` `{name, icon?, lat, lon, radiusM?}` (201; 409 at 1000 places), `PUT /api/places/[id]` (the whole place), `DELETE` (204); another user's id answers 404. `name` 1 to 40 characters; `icon` one of `home work school shopping sports family place`; `radiusM` 50 to 1000, default 300 ([design](design/places.md)). `/api/drives` and the trips of `/api/pulse` carry `startLat`, `startLon`, `endLat`, `endLon` for matching them.

`GET /api/places/dismissed` (session or key) answers `{dismissed: [{id, lat, lon, radiusM}]}`: the found spots the caller never wants offered again. Session only: `POST /api/places/dismissed` `{lat, lon, radiusM?}` (201 `{dismissed: {…}}`; 409 at 1000; values as for a place), `DELETE /api/places/dismissed/[id]` (204); another user's id answers 404 ([design](design/places.md)).

`GET /api/places/stays?device=serverId:deviceId&from=&to=` (session or key; ISO times, `from < to`, else 400) answers `{stays: [[lon, lat, arrived, left, insideS, drive, until], …]}`: one device's stays between its drives that touch `[from, to)`. A stay under `webservice.stop_min` (5 minutes) is left out. Times are epoch ms, `null` where no drive on record says; `insideS` is the part inside the range, `drive` the start of the drive that ended there, `until` what it is counted to (`left`, or the newest position while the device still stands, at most `to`). Drives from 31 days before `from` are read, so that a stay over it has an arrival, and up to now, so that one over `to` has its departure. The places page asks once per selected device and finds the places in the browser ([design](design/places.md)).

### Track import

Admin only. The webservice stores files; the loader parses them and writes `km_positions` ([Track import](design/track-import.md)).

- `POST /api/devices/import` `{name}`: a new device (`source='import'`), `{serverId, deviceId}`.
- `POST /api/devices/import/files` `{serverId, deviceId, name}`: starts a file, `{id}`.
- `PUT /api/devices/import/files/[id]?at=<byte>`: one piece of the gzipped file.
- `POST /api/devices/import/files/[id]` `{action}`: `finish` (the pieces become the file; `{id, duplicate}`), `go` (load a checked or taken out file), `retry` (check again), `remove` (take its positions out), `discard` (drop a file that has no positions). 409 where the status does not allow it.
- `GET /api/devices/import/files`: metadata and status of every file.
- `GET /api/devices/import/files/[id]/original`: the file as sent.

Creating calls answer 201; `discard` also drops a file whose positions were removed.

Status: `uploading` → `stored` → `checking` → `checked` → `go` → `loading` → `loaded` → `remove` → `removing` → `removed`, `failed` from any working one.

### Demo data

Admin only, session only. Four simulated people from `demo/` as import devices and two taxis as phones (`osmand`), with the identifiers `demo:<key>`; the loader's job `loader.demo` writes the last 70 days of the people's archive and six rounds of each taxi's loop ([design](design/pipeline-lifecycle.md#demo-data-arrives-archived)). While `demo:taxi1` or `demo:taxi2` exists, the web service sends their further fixes as a phone's (`lib/server/demoTaxi.ts`).

- `GET /api/demo`: `{devices, loading, pct, failed}`.
- `POST /api/demo`: loads them (201). 409 while any device exists, or while removed demo data is still being purged.
- While it loads, `/api/v1/mvt` and `/api/heat` answer `Cache-Control: no-store` (the service knows from `POST` and from `GET` being polled), and the map then asks under other addresses (`rev`) after the first week and at the end.
- `DELETE /api/demo`: deletes the demo devices as any device is deleted (`{removed}`). The loader then drops their markers, jobs and places.

### Share links

**Paths:** public view `GET /tripshare/{token}`, its data `GET /tripshare/{token}/track`, its live socket `/ws/traccar?token=`; made by every signed-in user from the device card or beside a drive (session, below), managed in Settings → Share links (own links; an admin sees all) and by the machine API `POST /api/share-tokens`, `PUT|DELETE /api/share-tokens/{token}` (the caller's Traccar bearer token, which must see the device). A link of the machine API lasts `ttlSeconds`: 7 days when omitted, 0 = no expiry, at most 366 days.

**Session endpoints:** `GET /api/shares` (the caller's own links; `?device=serverId:deviceId` narrows them and adds `driveStart`, epoch ms of the running drive or null); `POST /api/shares` (`ShareRequest`, `lib/shared/shareRequest.ts`; 403 for a device the caller does not hold); `GET /api/shares/{id}` (`ShareSettings`) and `PATCH /api/shares/{id}` (`ShareChange`: any of `name`, `speed`, `places`, `to`, `last`, `password`; maker or admin, running link only, 404 otherwise; audited as `share.update`); `DELETE /api/shares/{id}` (`id` = token hash; ends an own link, removes one that is over, 404 otherwise). Who is answered what on the public paths, and what the switches leave out: `docs/design/sharing.md`. With a device, `GET /api/shares` also gives `lastFix` (epoch ms or null). While a live window has no fix, the track answer (no bbox) carries `last: {ts, lat, lng}`, the position kept in `shows.last`. `GET /tripshare/{token}/track?ahead=1` adds `ahead: {arrivesAt, line}` (epoch ms or null once there; `[lng, lat]` pairs) for a live link with a destination.

**Connection:** a link names its device as `(server_id, device_id)` in `km_share_tokens`; device ids repeat across servers. The track comes from KalaMaps' tables by that pair. The connection, while enabled with a service token and a base URL (`resolveShareRelay`, `src/lib/shared/relayDb.ts`), adds the live edge: the Traccar prefill of the track and the upstream of the socket. Without one (a device that sends straight to KalaMaps, a connection disabled or removed) there is no prefill and the socket is fed by the stored fix and the push bus (`shareFeed.ts`); a socket open when that changes is closed with 1012 and the page reconnects. A socket with `?token=` carries the link's frames for everybody, logged in or not. A link with `server_id` NULL (made before the column) falls back to the sole enabled connection; without exactly one it is not served (track 503, socket 401). `POST /api/share-tokens` takes an optional `serverId`: without it the sole enabled connection is used and stored, with several enabled the answer is 400 naming the field.

**Secret (optional, per link):** `km_share_tokens.secret_hash` (scrypt, NULL = open link). Set at creation (the admin's form, `password` of a `ShareRequest`, or `secret` in the `POST /api/share-tokens` body: free text, non-empty, kept exactly as typed) and later set, replaced or removed by its maker or an admin (`PATCH /api/shares/{id}`, Edit in Settings → Share links). A link with a secret serves nothing (no device, window, track or live feed) until the viewer enters it on `/tripshare/{token}`; a right entry sets the cookie `kmsh_<16 hex of sha256(token)>` (HttpOnly, SameSite=Lax, Path=/, so it reaches the socket upgrade too; Secure follows `sessionCookieOptions`). Gates: page load, `/track` (403) and the `?token=` socket upgrade (401).

**Place names (optional, per link):** `km_share_tokens.places_user_id`, set by the "place names" switch to the link's maker (to the admin who turns it on, on a link without one), NULL = none; links from the machine API have none. The page load sends that user's places that hold the window's first or last `km_pruned` point or a rest (`webservice.stop_min`, 5 min, without moving on `webservice.min_trip_m`, 200 m); in a live window the newest point counts only while the car stands there. An open page reads them again only when the link's switches change.

Gotchas: one cookie per link, so several links coexist in a browser. The cookie value is an HMAC over the token hash keyed by `secret_hash`, so setting, changing or clearing the secret signs viewers out (open sockets are closed by the recheck). Setting the same text again also does, as the hash is re-salted. Wrong entries are limited: the `unlock` action counts each attempt before the scrypt (`beginPasswordAttempt`, `rateLimiter.ts`) per client address (20 per 15 min) and per link (5 free, then 15 s doubling to 15 min); a right entry clears the link's back-off, and the 429 is answered before any scrypt.

### User Preferences

**Path:** `PUT /api/user/prefs` with a JSON object of preferences; no GET (prefs arrive on the session user, and `normalizeUserPrefs` repairs stored unknown or invalid values to defaults).

**Auth:** Session only, self-service by design: the user id comes from the session, never the request, so there is no cross-user write to authorise.

**Merge:** partial. Known keys in the body are validated and merged into `km_users.prefs` with jsonb `||`, so a page writes only the key it owns. The merge is top-level: `mapDefault` is replaced whole, not deep-merged. Unknown keys are ignored.

| Key                   | Accepts                                                                                                                                                                                                                                                                           | Default                                           | Meaning                                                                                                                                                                                                                                                    |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `theme`               | `dark`, `auto`, `bright`                                                                                                                                                                                                                                                          | `dark`                                            | Interface colours, `auto` following the system; written by the server as `<html data-theme>`, `dark` on pages without a user                                                                                                                               |
| `mapLook`             | `app`, `bright`, `dark`                                                                                                                                                                                                                                                           | `app`                                             | Base map mode, `app` following `theme`; written by the server as `<html data-map>`; see [Map look](design/map-look.html)                                                                                                                                   |
| `deviceSecondary`     | `none`, `uniqueId`, `phone`, `model`, `contact`, `category`                                                                                                                                                                                                                       | `uniqueId`                                        | Field on the second line of a sidebar device row                                                                                                                                                                                                           |
| `deviceBatteryText`   | boolean                                                                                                                                                                                                                                                                           | `true`                                            | Numeric charge under the battery icon                                                                                                                                                                                                                      |
| `hideDisabledDevices` | boolean                                                                                                                                                                                                                                                                           | `true`                                            | Hide Traccar-disabled devices from the device list and live layer; the device list has its tick                                                                                                                                                            |
| `showInternalNames`   | boolean                                                                                                                                                                                                                                                                           | `false`                                           | Settings pages: show internal names (setting keys, tables, job kinds) beside the plain labels                                                                                                                                                              |
| `positionItems`       | comma-separated keys of word characters, `.`, `-`, spaces, up to 2000 characters                                                                                                                                                                                                  | `fixTime,address,speed,parkedSince,totalDistance` | Rows of the `/map` device card, in order; empty or blank reads as the default                                                                                                                                                                              |
| `mainDevice`          | `serverId:deviceId` string, or `null`                                                                                                                                                                                                                                             | `null`                                            | Device the Insights pages open on; `null` = automatic. Only the format is validated, not that the device exists or is granted                                                                                                                              |
| `deviceLooks`         | object by `serverId:deviceId`; each entry any of `color` (0..7, a swatch of `deviceColor.ts`), `atStart` (`false`), `hidden` (`true`: off this user's map and device lists, see Device looks), `positionItems` (the device's own card rows: as `positionItems`, at least one key) | `{}`                                              | The user's own look of a device; see [Device looks](design/device-looks.html). Written whole (the merge is top-level). A write with an unknown key, field or value is refused; on a read only that part is dropped. A deleted device's entry stays, unused |
| `pulseWidgets`        | `null`, or up to 50 entries `id`, `id:full` or `id:col` (id matching `^[a-z][a-z0-9-]{0,39}$`, ids unique)                                                                                                                                                                        | `null`                                            | Ordered widgets of the Pulse Device tab with an optional width; `null` = the default layout. Ids no widget file defines are accepted (a layout outlives a removed widget) and dropped on render; see [Pulse widgets](design/pulse-widgets.html)            |
| `speedMarks`          | `null`, or up to five whole numbers 5..300, ascending, no doubles                                                                                                                                                                                                                 | `null`                                            | Speeds (km/h) marked in Route analysis and the Drive view; `null` = the server's `webservice.speed_marks_kmh`, `[]` = none                                                                                                                                 |
| `mapDefault`          | `null`, or `{latitude ±90, longitude ±180, zoom}` with `zoom` `null` or > 0                                                                                                                                                                                                       | `null`                                            | Home map view; `null` = the KalaMaps-wide default                                                                                                                                                                                                          |

`USER_PREFS_GUARDS` in `src/lib/userPrefs.ts` is the single statement of what is valid: this endpoint rejects with it and renders repair with it.

**Response:** 200 with the full normalised prefs object after the merge. 400: body not parseable JSON (`Body must be a JSON object of preferences`), a known key with an invalid value (`Invalid <key>: <value>`, first failing key in registry order), or no known key (`No known preference in body`). A truthy non-object JSON body (a number, a non-empty string, `true`) is not guarded: the key scan throws and the route answers 500.

**Shared account** (`KM_SHARED_ACCOUNT`): the same request and answer, but the patch is merged into a cookie of the browser (`km_prefs[_<port>]`), no row is written and no list change published. 413 when the cookie would pass 3500 characters.

**Device card:** selecting a device on `/map` (a live marker or a list row: the camera follow) opens a floating card, as Traccar's does. A `positionItems` key has a row exactly when the live position has it as a field or an attribute, never 0 or a placeholder for a missing one; `parkedSince` is the answer of `/parked`, `status` and `lastUpdate` are Traccar's device record. A row once shown stays while the card is open, with its last value. `speed` and `parkedSince`, both chosen, are one line at the place of the first: a fix at speed no older than `STOP_S` shows the speed, else the arrival, else the speed; with no live position, `parkedSince` alone. Footer links: Replay, Drives, Pulse, Route analysis (with access to the statistics) and the gear, to the device's settings page. Close hides the card only: the follow runs on until the device is clicked again (that shows the card); a click on another device follows it with the card still hidden. The list scrolls to the followed row; a closed phone panel scrolls when it opens. Rows: `src/lib/utils/deviceCardRows.ts`; names and formats: `src/lib/utils/values.ts`.

**Device settings page:** `/settings/devices/[ref]` (`ref` = `serverId:deviceId`), for whoever may see the device (the guard of `/api/devices/[id]/last`; anyone else gets 404). A form in Traccar's arrangement; **nothing is stored before Save**, which sends what changed: the identifier of a phone (`PATCH /api/devices/[id]/phone`), the [details](#device-details-kept-here) (admins; a synced field emptied goes into `reset`), then the user's `deviceLooks`, `mainDevice` and `positionItems` (`PUT /api/user/prefs`), and goes back. A refusal stays on the page; what was written before it is stored. Attributes: every field and attribute, live, searched and ticked for the card as the map's device list is, "For all devices" (`positionItems`) or this one (`deviceLooks[..].positionItems`); the last tick cannot be taken. The page load reads what the device sent of late (`queryRecentValues`): per attribute key the newest value of its newest 2000 `km_positions` rows, of `km_pruned` when it has none there, plus the newest fix's own fields. A value the newest fix lacks shows its age. `address`, `protocol` and the other fields that are not stored come from the live position only. Back to the map the device is followed and its card open.

**Live follow:** the icon shows where the device is now ([why](design/live-position.html)). Every fix of an update goes into the device's engine (`fixes` on the `LiveData` position; `followEngine.ts`, one per device, `liveMotion.ts`); between fixes the sample runs on from the newest one, along the forecast's way where one fits, else on its heading. At a steady speed it moves at that speed within a quarter; a correction is at most a fifth of the speed. The camera, the followed marker, the ends of the live trail and of the forecast, and the map's route strip are all at that one sample (`followPoint`); device card and dial show the newest fix. The shared page's live follow runs on the same engine; Replay and playback keep their own clock on the recorded line (`trackMotion.ts`).

**Live markers not followed:** the same engine by the same rule, so two feeds of one device stand together, followed or not. A marker writes only when it reaches another pixel, more than 50 moving ones move 15 times a second, and groups are laid out again every 250 ms. Over more than 300 m a marker in view fades out and in at the new place (`FADE.ms`); out of view it is set; with reduced motion it stands at its newest fix (`LiveDeviceMarkers.svelte`).

**Parked since:** `GET /api/devices/[id]/parked?server=` (session or key) answers `{serverId, deviceId, parked: {since, lat, lon} | null, moving}` (`storage/parked.ts`; `moving`: arrived under `stop_min` ago, so not parked; false with `parked` null means unknown). The place is the newest stored fix; `since` is the first fix after the last one more than `webservice.min_trip_m` (200 m, as for a trip) from it, in `km_positions`, else `km_pruned`. `null` while the arrival is under `webservice.stop_min` (300 s) old, when the fixes there span less and the newest reports 3 km/h or more (silent at speed), and when no stored fix lies farther off (standing since before the stored positions). The card asks as it opens and once after the live position has stayed `STOP_S` + 90 s (the loader's lag) around a place, and drops the answer when the live position is more than `min_trip_m` away; an answer that says under way is asked again after the same time.

**Gotcha:** `mapDefault`, and `deviceSecondary` when Traccar holds a field this build can show, are rewritten from the user's Traccar record on OIDC login (`routes/auth/callback/+server.ts`) and on connection Sync (`lib/server/users.ts`); Traccar wins, so a PUT of those can be overwritten.

**Users from Traccar:** the device poller (`src/lib/server/devicePoller.ts`, cadence `DEVICE_POLL_MS`) asks each connection for `/users` after its devices and adds the accounts not yet here ([rules](design/identity-and-access.html)). Settings → Users shows why a connection's last round failed (kept in memory).

---

### Own Password

**Path:** `PUT /api/user/password` with `{currentPassword, newPassword}`.

**Auth:** Session only; the account is the session user, never one named in the request. Allowed when the account has a local password (`km_users.password_hash`) and is not `readonly`, or is an administrator; read from the row on each request (`security/ownPassword.ts`).

**Response:** 200 `{ok: true, endedSessions}`: the hash is replaced, every other `km_sessions` row of the account is deleted, the caller's stays; a `password-change` row goes to `km_audit` (target `user:<id>`). Refusals answer `{message}`: 403 when `readonly` or without a local password, 429 after too many wrong passwords, 400 for a wrong current password or a new one under 8 characters, 409 when the row changed between the check and the write.

### Access keys

Owner of use and limits: [API and MCP](api.md). The list of what a key may call, which is also the source of the API description: `lib/server/api/catalog.ts`.

| Endpoint                             | Auth           | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------ | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/user/keys`                 | session        | own keys: `{keys: [{id, name, hint, createdAt, expiresAt, lastUsedAt}]}`                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `POST /api/user/keys`                | session        | `{name, expires: "30d"\|"90d"\|"1y"\|"never"}` → 201 `{key, info}`; `expires` defaults to 90d; 409 at 20 keys                                                                                                                                                                                                                                                                                                                                                                                  |
| `DELETE /api/user/keys/[id]`         | session        | own key only, else 404                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `GET /api/openapi.json`              | session or key | OpenAPI 3.1 of the key endpoints                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `POST /api/mcp`                      | key            | MCP server; GET and DELETE answer 405                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `GET /api/devices/[id]/last?server=` | session or key | `{serverId, deviceId, fix}`: newest row of `km_positions` (spikes skipped), else of `km_pruned`; `fix.speedKmh` (rounded to 0.1) and the other measurements are null where not sent. `fix.satTs` is the newest `km_positions` fix that does not report `sat` 0 (within its newest 20,000 rows, else null): a tracker without satellites stamps new times on a held position, so the device card shows this time as "Fix time" then. `server` is needed when several servers carry the id (400) |

With a key: 401 `invalid_key` (unknown, deleted, expired, account disabled), 403 `key_not_allowed` (not listed, or outside `/api/`), 429 with `Retry-After`. Key creation and deletion are audited (`api-key-create`, `api-key-delete`).

### Devices, jobs and settings

**Two device pages.** Settings → Devices (`/settings/devices`) lists the devices the caller sees: icon of the category, colour, state, a tick that only selects (the search row's takes all shown) with the actions Tracks on Map (`deviceLooks.atStart`), Hide and Show for the selected in one write, and for admins "Add device" (also `?add=1`), a phone's card, Accept (coverage `window`) and Dismiss; each line leads to `/settings/devices/[ref]` (`deviceRefKey`). Its load carries no coverage, statistics or point counts. Settings → Stored data (`/settings/data`) holds history, progress, statistics, import, export and deletion; admins find it under Services, others at the end of the list.

Session only, admin unless said otherwise. A device is named by `{id}` (the Traccar device id) plus `serverId`.

| Endpoint                                               | Purpose                                                                                                                                                  |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/devices`                                     | any user, or a key: the devices the caller may see                                                                                                       |
| `DELETE /api/devices/[id]` `{serverId}`                | delete a device for good: registry row, grants and share links at once, its positions by the loader; 409 when unknown or already deleted                 |
| `GET /api/devices/deleted`                             | the markers that keep a deleted device out of the sync                                                                                                   |
| `DELETE /api/devices/deleted/[serverId]/[deviceId]`    | lift a marker; 409 while the positions are still being removed                                                                                           |
| `POST /api/devices/phone` `{name, uniqueId}`           | add an [OsmAnd phone](design/osmand-ingest.html)                                                                                                         |
| `PATCH /api/devices/[id]/phone`                        | rename it or change its identifier                                                                                                                       |
| `PATCH /api/devices/[id]/details`                      | [name, category, model, phone, contact, note](#device-details-kept-here)                                                                                 |
| `POST /api/devices/[id]/dismiss`                       | remove a pending phone that never stored data                                                                                                            |
| `GET\|PUT /api/devices/[id]/processing`                | per-device statistics switch `h3` (`GET ?server=`, `PUT {serverId, h3}`); any user with the device, changes by users only while `fuposta.opt_in_allowed` |
| `GET\|POST /api/jobs`, `GET /api/jobs/[id]`            | list (`?kind=&status=&limit=`, at most 200) and queue (`{kind, params}`, 409 when the same job waits or runs) jobs                                       |
| `POST /api/jobs/[id]/cancel`                           | cancel a queued job, ask a running one to stop                                                                                                           |
| `GET /api/settings`, `PUT\|DELETE /api/settings/[key]` | the `km_settings` overrides and their schema (`GET ?prefix=`); `PUT {value}`, `DELETE` reverts to the default                                            |
| `GET\|PUT /api/tiers`                                  | the LOD ladder, replaced whole (`{tiers}`)                                                                                                               |
| `GET /api/status/[kind]`                               | any user, or a key: `progress` (own devices), `health`, `workers`, `tables`, `pipeline`; `config` (admin): the environment, secrets masked               |
| `GET /api/storage`                                     | database, table and disk sizes                                                                                                                           |

`GET /api/health` needs no session: uptime and memory of the webservice process in Prometheus text format.

## Database Tables

All tables live in `kalamaps_db`, keyed `(server_id, deviceid, id)` where per-position; `server_id` is the `km_connections` slug, because Traccar ids are unique only within one server.

### Positions (loader / pruner)

| Table             | Owner      | Contents                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `km_positions`    | loader     | Raw rolling copy of Traccar positions, verbatim units (knots, naive-UTC fixtime); `is_spike` despike verdict, spikes retained for audit (`loader/schema.sql`). Second writer: the webservice `/api/osmand` route (OsmAnd-protocol push under its own `server_id`; loader despikes it as push units) ([design](design/osmand-ingest.html)). The loader also writes imported files into it, with negative ids ([design](design/track-import.html))                    |
| `km_loader_state` | loader     | Per-(server, device) cursors: despiked edge, backfill front, earliest-history probe                                                                                                                                                                                                                                                                                                                                                                                 |
| `km_pruned`       | pruner     | Kept rows 1:1 + `geom`, `d_log2`/`t_log2`, `skipped_points` and `skipped_idsum` (input fixes each keep represents and their ids' sum, the archive check's claim), `att_compressed` (value notes of the dropped fixes, [contracts](design/contracts.html)); partial GiST indexes: `km_pruned_geom_d{6,7,8,10,12}_i` with every column a tile reads in `INCLUDE` (index-only scan), `_d4`/`_d5` on geom alone, full-table GiST for the 8 m tier (`pruner/schema.sql`) |
| `km_pruner_state` | pruner     | Per-(server, device) resume cursor + carried state                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `km_kept_days`    | webservice | Finished days' drives, derived from `km_pruned`; may be emptied at any time                                                                                                                                                                                                                                                                                                                                                                                         |

### Control plane (webservice)

| Table                 | Contents                                                                                                                                                                                                                                                                                                                                                  |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `km_connections`      | Traccar data sources and/or OIDC IdPs; the loader reads enabled data-source rows for creds                                                                                                                                                                                                                                                                |
| `km_devices`          | Device registry (server-manager synced) with each device's [details](#device-details-kept-here) (`name`, `attributes`); `h3_enabled` opts a device into H3 ingestion. `coverage_window` is the per-device coverage **demand** (NULL = full history, interval = rolling window): the loader reconciles actual raw depth toward it, it is not a passive cap |
| `km_user_places`      | Places a user has named, deleted with the user ([Places](#places))                                                                                                                                                                                                                                                                                        |
| `km_dismissed_places` | Found spots a user has dismissed, deleted with the user ([Places](#places))                                                                                                                                                                                                                                                                               |
| `km_api_keys`         | Access keys, stored as hashes ([Access keys](#access-keys))                                                                                                                                                                                                                                                                                               |
| `km_deleted_devices`  | Markers of deleted devices: the sync skips them, the loader records the purge                                                                                                                                                                                                                                                                             |
| `km_deleted_users`    | Markers of deleted accounts: the automatic user round skips them                                                                                                                                                                                                                                                                                          |
| `km_tiers`            | The LOD ladder (log2_m, distance_m, time_min, min_zoom): read by pruner and MVT/trip-replay zoom resolution                                                                                                                                                                                                                                               |
| `km_settings`         | Runtime overrides (`webservice.*`, `loader.*`, `pruner.*`, `fuposta.*`, `osmand.*`); defaults live in consumer code                                                                                                                                                                                                                                       |
| `km_jobs`             | Job queue (`pruner.backfill`, `fuposta.rebuild`, `loader.fetch`, `loader.recheck`, `loader.demo`, …), claimed with `FOR UPDATE SKIP LOCKED`                                                                                                                                                                                                               |
| `km_file_import`      | Import files: the file (gzipped `bytea`, in the database backup), metadata, content summary, device, status. `km_file_import_pieces` holds an upload in progress                                                                                                                                                                                          |
| `km_workers`          | Worker liveness heartbeats (the System page reads these)                                                                                                                                                                                                                                                                                                  |
| `km_share_tokens`     | Share links: one device `(server_id, device_id)`, viewable window, validity, soft revoke, visit count, maker (`created_by`) and switches (`shows`); only the sha256 is the lookup key. `server_id` NULL = a link from before the column (see [Share links](#share-links))                                                                                 |

Schema in `src/lib/server/storage/kalamapsDb.ts`, which also owns the auth tables (`km_users`, `km_sessions`, `km_device_access`, `km_audit`).

### H3 statistics (ingestor)

Bin semantics (`future_position_stats/ingestor_schema.sql`, `ingestor.sql`): cells are H3 **resolution 12**; `time_bin` 0–167 = ISO dow×24 + hour from naive-UTC fixtime (Mon 00 = 0); `hour_of_day` = `time_bin % 24`; `direction_bin` = the cell's own direction bins (`km_dir_bins`, `ingestor.sql`): one per neighbour, pointing at its centre (id = H3's direction digit of the directed edge − 1, 0–5), and one per corner (id = 6 + H3's vertex number, 6–11), so 12 for a hexagon and 10 for a pentagon; each reaches halfway to the next, so widths follow the geometry (about 25–33°), and a bearing belongs to the bin with the nearest centre. A bin id names a direction only within its own cell: H3's frame turns across base cells and around pentagons, so nothing compares or adds ids of different cells. Whatever crosses cells goes through the bin's bearing: the r10 roll-up (`km_h3_agg_by_dir`) takes each child bin into the parent's bin that holds its centre (`km_dir_parent_bins`), and readers that pool neighbour cells take the neighbours' bins into the cell's (`km_dir_map`). fuposta's readers take a cell's bins from the database (`dir_bins.py`) and pick by bearing; there is no copy of the geometry in Python or TypeScript. Weighting: `n` = contributions (one per move segment per res-12 cell crossed, plus one per dwell segment; the sufficiency gate, not a fix count), `t` = Σ Δt dwell seconds; `sum_speed`/`m2`/`sum_cos`/`sum_sin` are Δt-weighted, so mean speed = `sum_speed / t`. Move segments (Δt ≤ 30 s, implied speed 5–250 km/h) are clipped through every res-12 cell they cross, sharing Δt proportional to in-cell length; dwells (below 5 km/h) cap Δt at 300 s in the start cell at their own speed (chord/Δt); gaps (the rest) book nothing. `direction_bin` uses the true bearing on the sphere. Two tdigests per group: time-weighted speed and signed acceleration (clamped ±15 m/s²).

| Table               | Grain                                                                                                                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `km_h3_agg`         | Device/server-blind: (h3_index@res12, hour_of_day, direction_bin), always maintained, the common consumer table                                                                            |
| `km_h3_agg_all`     | Rollup Σ over hour + direction, per (resolution ∈ {2,4,6,8,10}, parent cell): low-zoom tiles + reachability                                                                                |
| `km_h3_agg_by_dir`  | Rollup Σ over hour, direction kept, resolution 10 only: directional speed reads                                                                                                            |
| `km_h3_agg_by_hour` | Rollup Σ over direction, hour kept, per (resolution ∈ {2,4,6}, hour_of_day, parent cell): the hour view at low zoom                                                                        |
| `km_h3_stats`       | Heavy mode only: fine head per (server_id, h3_index, time_bin 0–167, direction_bin, device_id)                                                                                             |
| `system_cursors`    | Per-(worker, server, device) ingest cursor; worker `h3` holds the last processed bead's `last_fixtime` and `last_pos_id` (walked forward in time)                                          |
| `km_h3_todo`        | Queue of res-9 cells whose statistics are remade, for one hour of the day or all (changed hours, a device leaving the set, a rules change); derived, made again from the data when missing |
| `km_h3_jumps`       | One row per pass through a long hole in the positions ([Jumps](#jumps-through-tunnels), columns: [contracts](design/contracts.html))                                                       |

The rollups are upserted incrementally inside the same transaction as each ingest chunk (`km_h3_ingest_chunk`), so low zoom stays as fresh as street zoom; `km_h3_build_prerolls()` exists only for cold starts and post-rebuild refresh. The agg tables are device-blind, so a device leaving the statistics has its cells remade, not subtracted ([Remaking cells](design/h3-light-heavy-mode.html)).
