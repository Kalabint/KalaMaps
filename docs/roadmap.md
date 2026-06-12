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
- H3 statistics via a dedicated `/api/h3-cells` endpoint
- Infrastructure cleanup — removed GeoServer, MobilityDB, Trackintel, Nginx; integrated the `future_position_stats` (Fuposta) service
- Device list sidebar with filtering
- Route planning

### In Progress

- Device info tooltips and map style switching
- Performance optimisations (PostGIS tuning, server caching)
- UI enhancements (device grouping)
- Analytics
- Data pipeline rework — pruning / despike redesign (under evaluation)

### Planned

- Reports
- Settings / admin page — OIDC, H3, cron-job overview, pruner/refresh trigger, user management
- Traccar API decoupling — replace the direct `tc_positions` dependency with API-based ingestion (see [Traccar API Decoupling](design/traccar-api-decoupling.md))
- Comprehensive test coverage & user documentation
