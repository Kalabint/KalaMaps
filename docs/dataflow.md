---
title: Data Flow
nav_order: 4
---

# Data Flow

## Pipeline overview

```
tc_positions  ── raw GPS, written by Traccar; KalaMaps reads it as its single source
   │
   ├─[spatial_data_pruner · pg_cron]──► kalaMaps_*m_*min  (9 distance/time-pruned zoom tiers)
   │                                      ├──► /api/v1/mvt       ──► DeckGL MVTLayer
   │                                      └──► /api/trip-replay  ──► replay scrubber (capped at the finest tier)
   │        └ MVT serves z21+ straight from raw tc_positions, bypassing the pruned tiers
   │
   └─[ingestor.py · cursor poll by id]──► "kalaMaps_h3_Stats"  (per cell × hour-of-week × direction × device)
                                            │  REFRESH · pg_cron
                                            ├──► mat views _all · _by_dir · _24h · _24h_by_dir ──► /api/h3-cells ──► DeckGL H3HexagonLayer
                                            └──► resolution rollups _r10 · _r8 ──► fuposta: /api/reachability · route-eta · predict-path
```

The two branches are independent: a change to the pruner affects only the track tiles (MVT + trip-replay), **not** the H3 statistics, which are aggregated from raw `tc_positions` by the ingestor. (Auth is deliberately out of scope here — see [About](about.md) for the OIDC flow.)

## Tile Endpoints

KalaMaps serves spatial data through two independent endpoints, both auth-gated via SvelteKit's `(protected)` route group.

| Endpoint | Path | Format | Purpose |
|----------|------|--------|---------|
| MVT | `/api/v1/mvt/[z]/[x]/[y].mvt` | Protobuf (MVT) | Historical GPS tracks — rendered by DeckGL MVTLayer |
| H3 Cells | `/api/h3-cells/[z]/[x]/[y]` | JSON | H3 speed/density statistics — rendered by DeckGL H3HexagonLayer |

Both share the same PostgreSQL connection pool (`src/lib/server/db.ts`). GeoServer, MobilityDB, Trackintel, and Nginx have all been removed.

---

## MVT Endpoint

**Path:** `GET /api/v1/mvt/{z}/{x}/{y}.mvt`

**Auth:** Full session + device authorization via `authenticateAndAuthorize()` (`src/lib/server/traccarAuth.ts`). Returns 204 if the user has no authorized devices.

**Query parameters:**

| Param | Default | Description |
|-------|---------|-------------|
| `t_start` | now − 14 days | Start of time window (ISO 8601) |
| `t_end` | now | End of time window (ISO 8601) |
| `density_factor` | 1.0 | Multiplies snap-to-grid tolerance; increase to thin dense tiles |

**Device selection:** the client appends `device_ids` (the selected devices) to the tile URL, but the endpoint currently **ignores it** — the query filters by the server-side authorized list (`allowedDeviceIds`), so a tile carries all of the caller's authorized devices. The actual selection is applied client-side: the DeckGL layer only draws features whose `deviceid` is selected. (The `device_ids` param still varies the tile URL, so it doubles as a per-selection cache key.)

**Layer structure:** a single internal layer `base_features` (always included):

| Field | Type | Source column |
|-------|------|---------------|
| geometry | POINT (4326) | `geom` |
| `deviceid` | integer | `deviceid` |
| `timestamp` | integer (epoch) | `fixtime` |
| `speed` | float | `speed` |
| `direction` | float | `course` |

**Zoom → source table mapping** (defined in `src/lib/config.ts`):

| Zoom | Table |
|------|-------|
| 0–5 | `kalaMaps_8192m_2048min` |
| 5–9 | `kalaMaps_1024m_512min` |
| 9–10 | `kalaMaps_512m_256min` |
| 10–11 | `kalaMaps_256m_128min` |
| 11–12 | `kalaMaps_128m_64min` |
| 12–14 | `kalaMaps_64m_64min` |
| 14–18 | `kalaMaps_32m_64min` |
| 18–19 | `kalaMaps_16m_64min` |
| 19–21 | `kalaMaps_8m_64min` |
| 21+ | `tc_positions` (raw) |

**Thinning pipeline** (in `src/lib/server/queries/mvt.ts`):

1. Spatial filter: `ST_Intersects(geom, tile_bbox)`
2. Time filter: `fixtime BETWEEN t_start AND t_end`
3. Device filter: `deviceid = ANY(allowedDeviceIds)`
4. Snap to grid: `ST_SnapToGrid(geom_3857, snapTolerance)` — tolerance derived from the table name (e.g. `32m` → 32) × `density_factor`
5. Deduplicate snapped positions per device (`ROW_NUMBER() OVER (PARTITION BY deviceid, snapped_geom)`)
6. `ST_AsMVT` with configurable `extent`/`buffer` (`src/lib/config.ts` → `mvtConfig`) → protobuf response

**Caching:** `Cache-Control: public, max-age=3600`

---

## H3 Cells Endpoint

**Path:** `GET /api/h3-cells/{z}/{x}/{y}`

**Auth:** Layout-level session check. No per-device authorization — H3 stats are aggregate.

**Query parameters:**

| Param | Default | Description |
|-------|---------|-------------|
| `resolution` | derived from zoom | H3 resolution (4–12) |
| `collapse` | `none` | Time aggregation: `none`, `day`, or `all` |
| `time_bin` | current hour-of-week | 0–167 (hour-of-week) or 0–23 when `collapse=day` |
| `direction_bin` | null | Filter to a 30° direction slice (0–11) |

**Response:** JSON array of `{h3_index, n, mean_speed, p10, p50, p90}`. No geometry — DeckGL's H3HexagonLayer derives cell boundaries client-side from the `h3_index`.

**Data source selection:**

| collapse | direction_bin | Source |
|----------|---------------|--------|
| `all` | null | `kalamaps_h3_stats_all` |
| `all` | set | `kalamaps_h3_stats_by_dir` |
| `day` | null | `kalamaps_h3_stats_24h` |
| `day` | set | `kalamaps_h3_stats_24h_by_dir` |
| `none` | any | `kalaMaps_h3_Stats` (base table) |

**Cell resolution rollup:** cells with `n < 30` fall back to `resolution − 2` via `h3_cell_to_parent()`, so sparse cells don't appear at full resolution.

**Viewport computation:** `h3_polygon_to_cells()` converts the tile bbox to the H3 cell list at the requested resolution; only those cells are queried.

**Caching:** `max-age=3600` for `collapse=all`; `max-age=300` otherwise.

---

## Reachability / Travel Time

**Path:** `GET /api/reachability`

Proxied to the `future_position_stats` Python service (`/api/reachability`). Runs an H3 flood fill from a starting coordinate, expanding into neighbouring cells using historical speed data.

**Parameters:** `lat`, `lon`, `minutes`

**Algorithm:**

- Dijkstra flood fill on H3 resolution-10 cells
- Speed per cell from `kalamaps_h3_stats_all_r10`
- Directional speed refinement from `kalamaps_h3_stats_by_dir_r10` (primary + secondary bearing bin interpolation)
- Jensen's inequality correction: `effective_speed = speed / (1 + cv²)` to account for speed variance
- Sparse-cell fallback: an r10 cell with too few observations borrows its r8 parent's mean speed (`kalamaps_h3_stats_all_r8`)

---

## Trip Replay

**Path:** `GET /api/trip-replay/{deviceId}?from=&to=&zoom=`

**Auth:** Full session + device authorization (403 if the device is not in the caller's authorized list).

Returns ordered positions for one device over a time window, used by the replay scrubber. Reads the **same pruned `kalaMaps_*m_*min` tables** as the MVT endpoint, selected by zoom — but capped at the finest pruned tier (`kalaMaps_8m_64min`); it never serves raw `tc_positions`.

**Response:** JSON `{ metadata: { layer, detail, pointCount }, positions: [{ ts, lat, lng, speed, course, alt }] }`, ordered by `fixtime`. Speed is converted to km/h (`speed * 1.852`).

This is the second consumer of the pruner output (alongside MVT). A change to the pruning algorithm changes the point density and per-point cadence seen here.

**Caching:** `Cache-Control: private, max-age=60`

---

## Database Tables

### Pruned position tables (maintained by pg_cron)

Built by `spatial_data_pruner_setup()`. Full algorithm: [`postgis/ReadMe.md`](https://github.com/Kalabint/KalaMaps/blob/main/postgis/ReadMe.md).

| Table | Distance | Time | Refresh |
|-------|----------|------|---------|
| `kalaMaps_8192m_2048min` | 8192 m | 2048 min | Every 2 hours |
| `kalaMaps_1024m_512min` | 1024 m | 512 min | Every hour |
| `kalaMaps_512m_256min` | 512 m | 256 min | Every 30 min |
| `kalaMaps_256m_128min` | 256 m | 128 min | Every 15 min |
| `kalaMaps_128m_64min` | 128 m | 64 min | Every 8 min |
| `kalaMaps_64m_64min` | 64 m | 64 min | Every 7 min |
| `kalaMaps_32m_64min` | 32 m | 64 min | Every 6 min |
| `kalaMaps_16m_64min` | 16 m | 64 min | Every 5 min |
| `kalaMaps_8m_64min` | 8 m | 64 min | Every 4 min |

### H3 statistics tables

| Table | Granularity |
|-------|-------------|
| `kalaMaps_h3_Stats` | Per H3 cell, per 168-slot hour-of-week bin |
| `kalamaps_h3_stats_all` | Per H3 cell, all time (materialized view) |
| `kalamaps_h3_stats_24h` | Per H3 cell, per 24-slot hour-of-day (materialized view) |
| `kalamaps_h3_stats_by_dir` | Per H3 cell + 30° direction bin, all time (materialized view) |
| `kalamaps_h3_stats_24h_by_dir` | Per H3 cell + direction bin + hour-of-day (materialized view) |
| `kalamaps_h3_stats_{all,by_dir,24h_by_dir}_r{8,10}` | r8/r10-pinned rollups of the views above (materialized views) — read by the reachability / `fuposta` service |

The `kalaMaps_h3_Stats` base table is populated by the `future_position_stats` ingestor (`ingestor.py`), which polls `tc_positions` in `id` order — there is no database trigger. The materialized views are refreshed by pg_cron.
