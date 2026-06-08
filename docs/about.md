---
title: About
nav_order: 2
---

# About KalaMaps

## Architecture

```
GPS Devices → Traccar → PostgreSQL/PostGIS → SvelteKit Web Service → Browser
                  ↓                                    ↑
              OIDC Auth ──────────────────────── Session Cookie
                  ↓
            WebSocket API → Real-time position updates
```

## Components

### KalaMaps Web Service
- **Technology**: SvelteKit 5 + Node.js
- **Port**: 27155 (production), 5173 (development)
- **Responsibilities**:
  - Serves the web UI
  - Generates MVT vector tiles from PostGIS
  - Proxies WebSocket connections to Traccar for live data
  - Handles OIDC authentication via Traccar
  - Serves H3 statistics API endpoints

### Traccar Server
- **Technology**: Java-based GPS tracking platform
- **Ports**: 27889 (web UI), 5056 (device tracking protocol)
- **Responsibilities**:
  - Receives GPS data from devices via multiple protocols
  - Stores raw positions in PostgreSQL (`tc_positions`)
  - Acts as the OIDC identity provider for KalaMaps
  - Provides WebSocket API for real-time updates

### PostgreSQL with PostGIS
- **Technology**: PostgreSQL 17 + PostGIS + H3 extension
- **Port**: 5445
- **Key tables**:
  - `tc_positions` — raw GPS positions from Traccar
  - `kalaMaps_*m_*min` — zoom-level pruned/aggregated position tables (9 tiers)
  - `kalaMaps_h3_Stats` — H3 cell statistics (speed, direction, per hour-of-week)
  - Materialized views: `kalamaps_h3_stats_all`, `kalamaps_h3_stats_by_dir`, `kalamaps_h3_stats_24h`, `kalamaps_h3_stats_24h_by_dir`

### future_position_stats (Python service)
- **Technology**: Python + Flask + psycopg2
- **Purpose**: Computes H3 hexagonal statistics from `tc_positions`; runs the reachability flood fill API
- **API endpoints** (each a top-level SvelteKit proxy route):
  - `GET /api/reachability` — H3 flood fill travel time isochrones
  - `GET /api/fuposta` — future-position query (proxies to Python `/api/query`)
  - `POST /api/route-eta` — estimated travel time along a route
  - `GET /api/predict-path` — next position prediction

## Authentication

Traccar acts as the OIDC identity provider. The login flow:

1. Browser hits `/auth/oidc` → redirected to Traccar login
2. Traccar redirects back to `/auth/callback` with an authorization code
3. SvelteKit exchanges code for tokens, sets a session cookie
4. All protected routes validate the session cookie on every request

**Important**: `NODE_ENV=development` is required when running over HTTP. Setting `production` marks cookies `Secure`, which breaks OIDC over plain HTTP.

## Data Pipeline

### Real-time path
```
GPS Device → Traccar (device protocol) → tc_positions → WebSocket → Browser
```

### Historical / tile path
```
tc_positions → pruned tables (pg_cron) ─┬─ MVT tile endpoint → DeckGL MVTLayer
                                        └─ trip-replay endpoint → replay scrubber
```
The pruned `kalaMaps_*m_*min` tables have two consumers: the MVT endpoint and trip-replay. A change to the pruning algorithm changes the point density and per-point cadence seen by both.

### H3 statistics path
```
tc_positions → H3 ingestor (ingestor.py, polls by id) → kalaMaps_h3_Stats → mat view refresh (pg_cron) → H3 API → DeckGL H3HexagonLayer
```

## Security

- All UI and API routes are session-gated via the `(protected)` SvelteKit route group
- Device authorization: users can only query data for devices they own in Traccar
- SQL injection prevention: parameterized queries via `pg` pool
- HTTPS via your own reverse proxy (Traefik or nginx); not included in the stack
