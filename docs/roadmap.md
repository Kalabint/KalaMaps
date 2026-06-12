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
- KalaMaps-owned user management — local login, optional Traccar OIDC with
  approval-mode whitelisting, per-user device grants, audit log
- Settings & control plane — per-service settings, job queue, schedules,
  LOD tier editor, system observability (workers/tables/cron/env)
- Per-device processing consent (opt-in pipelines, opt-out purges)

### In Progress

- Data-plane services — `kalamaps_loader` (REST-API ingestion, the only
  Traccar client) + `kalamaps_pruner` on the redesigned algorithm
  (see Design → Service Contracts)
- Stats page for data exploration
- Mobile styling for the settings area; users page restyle to the design system
- Worker adoption of the control-plane DB face (heartbeats, job claim, settings snapshot)
- Mobility data API behind the webservice proxy (unpublish :5001, inject device scope)
- Device info tooltips and map style switching
- Performance optimisations (PostGIS tuning, server caching)
- UI enhancements (device grouping)
- Analytics

### Planned

- Reports
- Comprehensive test coverage & user documentation
