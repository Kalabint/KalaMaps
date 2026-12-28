---
title: Home
nav_order: 1
---

<p align="center"><img src="assets/logo.svg" alt="KalaMaps logo" width="140"></p>

# KalaMaps

KalaMaps is a Traccar add-on that renders the full position history (every stored GPS point at once) as a zoom-adaptive point map, with H3 cell statistics and trip replay on top.

## Motivation

This project aims to show all the data in a Traccar DB simultaneously. It evolved over time from a simple Leaflet HTML file with a GeoServer backend to this full-stack environment. Because a Traccar DB can hold a great many datapoints, it has quite a few optimisations in it to allow for fast viewing of big datasets.

## Key Features

- Full dataset visualisation: all historical GPS points, not just recent positions
- High-performance rendering: DeckGL + WebGL handles millions of points smoothly
- Real-time integration: live position updates via WebSocket alongside historical data
- Map tools, layers on `/map`: Traffic map (per-H3-cell speed, direction, and density, using Uber's H3 indexing), Travel-time isochrones, Fog of war, Heatmap, Passes
- Statistics tools: Pulse, Drives, route analysis along a planned route, Live delta
- Vector tile backend: zoom-adaptive MVT tiles for efficient data delivery
- Trip replay: scrub through historical trips
- A drive as a picture to send: the line coloured by speed and the drive's figures, as a story, a square or a transparent sticker; drawn in the browser; with the device's name, the places and an OpenStreetMap map behind the line, each a switch, and coordinates when switched on
- [Import tracks](import.md) from GPX, GeoJSON and Google Timeline files

## Screenshots

<!-- Rendered by kalaMaps_webservice/tests/ui/doc_shots.cjs. -->

**Map**: every stored point at once, coloured by speed:

![KalaMaps map: full-dataset, speed-coloured point cloud](screenshots/map.png)

**Traffic map**: per-H3-cell statistics (density / speed), extruded in 3D:

![KalaMaps Traffic map: H3 cell statistics](screenshots/heatmap.png)

**Replay**: a single drive at the playhead, with the usual speeds on the road ahead:

![KalaMaps trip replay with route strip and speed gauge](screenshots/replay.png)

## Architecture

Historical data is read from PostgreSQL; live positions are relayed from Traccar's WebSocket by the web service. The two stored-data pipelines (track tiles and H3 statistics) are detailed in [Data Flow](dataflow.md). Authentication is a separate concern, covered [below](#authentication).

## Services

| Service               | Port                     | Role                                                                                              |
| --------------------- | ------------------------ | ------------------------------------------------------------------------------------------------- |
| `kalamaps_webservice` | 27155, 5173 (dev server) | SvelteKit UI + API; serves MVT tiles and the H3 endpoints; proxies Traccar's WebSocket            |
| `kalamaps_postgis`    | 5446 (loopback only)     | PostgreSQL 17 + PostGIS + H3, `kalamaps_db`: `km_positions`, `km_pruned`, H3 stats, control plane |
| `kalamaps_loader`     | n/a                      | Python: pages Traccar's REST API into `km_positions` and despikes it                              |
| `kalamaps_pruner`     | n/a                      | Python: LOD-tags kept points from `km_positions` into `km_pruned`                                 |
| `kalamaps_fuposta`    | n/a                      | Python: H3 stats ingestor + reachability / route-eta / predict-path API                           |

Traccar itself runs as a separate stack: GPS ingestion + optional OIDC identity provider; KalaMaps reaches it through the connections registered in `km_connections`.

## Technology Stack

| Layer          | Technology                                             |
| -------------- | ------------------------------------------------------ |
| Frontend       | SvelteKit 2 (Svelte 5), TypeScript, DeckGL, MapLibre GL JS |
| Backend        | Node.js (SvelteKit server routes)                      |
| Database       | PostgreSQL 17, PostGIS, H3 extension                   |
| Auth           | KalaMaps accounts (local login), optional Traccar OIDC |
| Infrastructure | Docker Compose                                         |

## Quick Start

```bash
git clone <repo> && cd KalaMaps
cp .env.template .env   # set KM_ADMIN_USERNAME/PASSWORD: seeds the first admin
docker compose up -d
```

Open the UI on port `27155` and log in as the seeded admin. See the [Installation Guide](installation.md) for full setup, and [Deployment](deployment.md) for production.

## Authentication

KalaMaps owns its accounts (`km_users`): local username/password login, with
Traccar as an optional OIDC provider. An OIDC login provisions a local
account and imports that user's Traccar devices; by default new OIDC
accounts await admin approval. All protected routes validate the KalaMaps
session cookie against the database on every request; Traccar is not
required for identity. Details and reasoning:
[Identity & Access](design/identity-and-access.md).

**Important:** behind an HTTPS proxy set `KM_TRUSTED_PROXIES`; see the [environment rule](deployment.md#environment), and [Troubleshooting](troubleshooting.md) if login fails.

## Security

- Every route requires a session (`hooks.server.ts`), except the login pages, `/api/health`, `/api/osmand` (the device's unique id is the credential) and share-link paths. Programs use a read-only access key instead: [API and MCP](api.md)
- Device authorisation: users can only query data for devices granted to them (`km_device_access`, seeded from their own Traccar permissions on OIDC login)
- SQL injection prevention: parameterised queries via the `pg` pool
- HTTPS via your own reverse proxy: see [Deployment](deployment.md)
