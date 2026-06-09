---
title: Home
nav_order: 1
---

# KalaMaps

KalaMaps is a Traccar add-on for seeing your data in another light. It makes it possible to visualise all datapoints through time in one view, with a few inferred stats to dissect the data.

## Motivation

This project aims to show all the data in a Traccar DB simultaneously. It evolved over time from a simple Leaflet HTML file with a GeoServer backend to this full-stack environment. Because a Traccar DB can hold a great many datapoints, it has quite a few optimisations in it to allow for fast viewing of big datasets.

## Key Features

- Full dataset visualisation — all historical GPS points, not just recent positions
- High-performance rendering — DeckGL + WebGL handles millions of points smoothly
- Real-time integration — live position updates via WebSocket alongside historical data
- H3 hexagonal statistics — speed, direction, and density heatmaps using Uber's H3 indexing
- Vector tile backend — zoom-adaptive MVT tiles for efficient data delivery
- Trip replay — scrub through historical trips with smooth viewport following

## Screenshots

**Map** — every stored point at once, coloured by speed:

![KalaMaps map — full-dataset, speed-coloured point cloud](screenshots/map.png)

**Reports** — the H3 heatmap (density / speed), extruded in 3D:

![KalaMaps H3 heatmap](screenshots/heatmap.png)

**Replay** — scrub a single trip, with live speed and per-cell stats:

![KalaMaps trip replay with route strip and speed gauge](screenshots/replay.png)

## Architecture

```
GPS devices ──► Traccar ──► PostgreSQL/PostGIS ──► KalaMaps Web Service ──► Browser
                   │                                       ▲
                   └─ WebSocket (live positions) ──────────┘   (relayed to the browser)
```

Historical data is read from PostgreSQL; live positions are relayed from Traccar's WebSocket by the web service. The two stored-data pipelines — track tiles and H3 statistics — are detailed in [Data Flow](dataflow.md). Authentication is a separate concern, covered [below](#authentication).

## Services

| Service | Port | Role |
|---------|------|------|
| `kalamaps_webservice` | 27155, 5173 (dev server) | SvelteKit UI + API; serves MVT tiles and the H3 endpoints; proxies Traccar's WebSocket |
| `kalamaps_postgis` | 5445 | PostgreSQL 17 + PostGIS + H3 — stores `tc_positions`, the pruned tiers, and the H3 stats |
| `traccar_server` | 27889 (web), 5056 (tracking) | GPS ingestion + OIDC identity provider |
| `future_position_stats` | — | Python: H3 stats ingestor + reachability / route-eta / predict-path API |

## Technology Stack

| Layer | Technology |
|-------|-----------|
| Frontend | SvelteKit 5, TypeScript, DeckGL, MapLibre GL JS |
| Backend | Node.js (SvelteKit server routes) |
| Database | PostgreSQL 17, PostGIS, H3 extension |
| Auth | Traccar OIDC |
| Infrastructure | Docker Compose |

## Quick Start

```bash
git clone <repo> && cd KalaMaps
docker compose up -d
```

Access the UI at the hostname configured in `docker-compose.yml` (default port `27155`). See the [Installation Guide](installation.md) for full setup, and [Deployment](deployment.md) for production.

## Authentication

Traccar acts as the OIDC identity provider. The login flow:

1. Browser hits `/auth/oidc` → redirected to Traccar login
2. Traccar redirects back to `/auth/callback` with an authorisation code
3. SvelteKit exchanges the code for tokens and sets a session cookie
4. All protected routes validate the session cookie on every request

**Important:** `NODE_ENV=development` is required when running over HTTP. Setting `production` marks cookies `Secure`, which breaks OIDC over plain HTTP. See [Troubleshooting](troubleshooting.md) if login fails.

## Security

- All UI and API routes are session-gated via the `(protected)` SvelteKit route group
- Device authorisation: users can only query data for devices they own in Traccar
- SQL injection prevention: parameterised queries via the `pg` pool
- HTTPS via your own reverse proxy — see [Deployment](deployment.md)
