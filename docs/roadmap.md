---
title: Roadmap
nav_order: 9
---

# Roadmap

## Progress

### Completed

- Authentication flow and session management
- Login and dashboard pages
- Interactive WebGL map (MapLibre GL + DeckGL) with device markers
- Real-time device updates via WebSocket
- Initial Vector Tile endpoint (base_features layer, dynamic density)
- Error handling and logging for the MVT service
- Historical tracks integration with map
- H3 statistics via a dedicated `/api/h3-cells` endpoint (the in-MVT `h3_stats` layer was dropped)
- Infrastructure cleanup — removed GeoServer, MobilityDB, Trackintel, Nginx; integrated the `future_position_stats` (Fuposta) service
- Device list sidebar with filtering
- Route planning

### In Progress

- Device info tooltips and map style switching
- Performance optimisations (PostGIS tuning, server caching)
- UI enhancements (device grouping)
- Analytics
- Code cleanup / refactor (ongoing — see the Code Cleanup Plan below)

### Planned

- Reports
- Settings / admin page — OIDC, H3, cron-job overview, user management
- Traccar API decoupling — replace the direct `tc_positions` dependency with API-based ingestion (see [Traccar API Decoupling](traccar-api-decoupling.md))
- Comprehensive test coverage & user documentation

## Tile pipeline — next phase

1. **Refactor / dedup** — centralize remaining duplicated logic on both backend and frontend
2. **Optimize** — server-side caching, query performance

## Code Cleanup Plan (Factorio Cityblock Standard)

Ongoing refactor — progress is tracked in the commit history, not here. Target end-state:

1. **Authentication Module** – consolidate logic, define interfaces, slim hooks.
2. **MVT Service** – move DB/query logic to `src/lib/mvt`, formalise request/response types, add caching.
3. **Map UI Module** – clear component props, well-defined data flow & events.
4. **Live Data Handling** – typed data structures and modular processing pipeline.
5. **Configuration** – centralise in `src/lib/config.ts`, load from `.env` with validation.
6. **Utilities** – organise by domain, favour pure functions.
7. **Code Removal** – eliminate dead legacy code and redundant logic.
