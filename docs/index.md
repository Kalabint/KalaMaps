---
title: Home
nav_order: 1
---

<p align="center"><img src="assets/logo.svg" alt="KalaMaps logo" width="140"></p>

# KalaMaps

KalaMaps puts your entire position history on screen at once: a zoom-adaptive point map built for big datasets (tested to 20 million points), with statistics tools and trip replay on top. It takes different data sources: preferably Traccar and phones over the OsmAnd protocol, but also GPX and GeoJSON files. It works best with trackers that send often: at least every 30 seconds while driving, as longer gaps do not count in the traffic statistics, and ideally one to five times a second (1–5 Hz); ten positions a second are no problem (tested with 189 simulated cars and 4 million positions).

## Motivation

This project aims to show all the data in a Traccar DB simultaneously. It evolved over time from a simple Leaflet HTML file with a GeoServer backend to this full-stack environment. Because a Traccar DB can hold a great many datapoints, it has quite a few optimisations in it to allow for fast viewing of big datasets.

## Key Features

- The whole history at once, not just recent positions
- High-performance rendering: DeckGL + WebGL handles millions of points smoothly
- Real-time integration: live position updates via WebSocket alongside historical data
- Map tools, layers on `/map`: Traffic map (per-H3-cell speed, direction, and density, using Uber's H3 indexing), Travel-time isochrones, Fog of war, Heatmap, Passes
- Insights: Pulse, Drives, Review (a month or a year), Places, route analysis along a planned route, Live delta
- Vector tile backend: zoom-adaptive MVT tiles for efficient data delivery
- Trip replay: scrub through historical trips
- A drive as a picture to send: the line coloured by speed and the drive's figures, as a story, a square or a transparent sticker; drawn in the browser; with the device's name, the places and an OpenStreetMap map behind the line, each a switch, and coordinates when switched on
- [Import tracks](import.md) from GPX, GeoJSON and Google Timeline files
- Share links with a time limit and a password; named places
- Read-only [access keys, HTTP API and MCP server](api.md)

## Screenshots

<!-- Rendered by kalaMaps_webservice/tests/ui/doc_shots.cjs. -->

**Map**: the whole history at once, coloured by speed:

![KalaMaps map: full-dataset, speed-coloured point cloud](screenshots/map-bright.png)

**Traffic map**: per-H3-cell statistics (density / speed), extruded in 3D:

![KalaMaps Traffic map: H3 cell statistics](screenshots/heatmap-bright.png)

**Replay**: a single drive at the playhead, with the usual speeds on the road ahead:

![KalaMaps trip replay with route strip and speed gauge](screenshots/replay-bright.png)

## Architecture

Historical data is read from PostgreSQL; the web service relays live positions from Traccar's WebSocket and from phones sending over OsmAnd. The two stored-data pipelines (track tiles and H3 statistics) are detailed in [Data Flow](dataflow.md). Authentication is a separate concern, covered [below](#authentication).

## Services

| Service               | Port                     | Role                                                                                              |
| --------------------- | ------------------------ | ------------------------------------------------------------------------------------------------- |
| `kalamaps_webservice` | 27155                    | SvelteKit UI + API; MVT tiles, H3 endpoints, OsmAnd receiver; relays Traccar's WebSocket          |
| `kalamaps_postgis`    | 5446 (loopback only)     | PostgreSQL 17 + PostGIS + H3, `kalamaps_db`: `km_positions`, `km_pruned`, H3 stats, control plane |
| `kalamaps_loader`     | n/a                      | Python: loads Traccar's REST API and imported files into `km_positions`, despikes                 |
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

See the [Installation Guide](installation.md) to set it up and [Deployment](deployment.md) for production.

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

- Every route requires a session (`hooks.server.ts`), except the login pages, `/api/health`, `/api/osmand` (the device's unique id is the credential) and share-link paths. Programs use a read-only [access key](api.md) instead
- Device authorisation: users can only query data for devices granted to them (`km_device_access`, filled from Traccar's permissions by connection sync, OIDC login and, for new accounts, the device poller). The H3 statistics are the exception: they are made from all devices and shown to every account that has a device
