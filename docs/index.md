---
title: Home
nav_order: 1
---

# KalaMaps

KalaMaps is a GPS tracking visualization platform built as a Traccar add-on. It renders all historical GPS datapoints simultaneously using high-performance WebGL (DeckGL + MapLibre GL).

Unlike the standard Traccar interface which shows only recent positions, KalaMaps displays the complete dataset — every stored point — with speed-based color coding and zoom-adaptive resolution.

## Key Features

- **Full dataset visualization** — all historical GPS points, not just recent positions
- **High-performance rendering** — DeckGL + WebGL handles millions of points smoothly
- **Real-time integration** — live position updates via WebSocket alongside historical data
- **H3 hexagonal statistics** — speed, direction, and density heatmaps using Uber's H3 indexing
- **Vector tile backend** — zoom-adaptive MVT tiles for efficient data delivery
- **Trip replay** — scrub through historical trips with smooth viewport following

## Quick Start

```bash
git clone <repo> && cd KalaMaps
docker compose up -d
```

Access the UI at the hostname configured in `docker-compose.yml` (default port `27155`).

See the [Installation Guide](installation.md) for full setup including environment variables.

## Services

| Service | Port | Purpose |
|---------|------|---------|
| `kalamaps_webservice` | 27155, 5173 (dev server) | SvelteKit frontend + API |
| `kalamaps_postgis` | 5445 | PostgreSQL 17 + PostGIS + H3 |
| `traccar_server` | 27889 (web), 5056 (tracking) | GPS tracking + OIDC provider |
| `future_position_stats` | — | Python H3 statistics generator |

## Technology Stack

| Layer | Technology |
|-------|-----------|
| Frontend | SvelteKit 5, TypeScript, DeckGL, MapLibre GL JS |
| Backend | Node.js (SvelteKit server routes) |
| Database | PostgreSQL 17, PostGIS, H3 extension |
| Auth | Traccar OIDC |
| Infrastructure | Docker Compose |
