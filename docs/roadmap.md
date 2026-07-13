---
title: Roadmap
nav_order: 9
---

# Roadmap

## Completed

- Authentication & user management — KalaMaps-owned local accounts, optional
  Traccar OIDC with approval-mode whitelisting, per-user device grants, audit log
- Connection Sync — provisions users and device grants from the Traccar roster
- Interactive WebGL map (MapLibre GL + DeckGL) with live WebSocket updates
- Vector tile endpoint (MVT, dynamic density) and historical track rendering
- Data-plane services live — `kalamaps_loader` (REST ingestion, the only Traccar
  client) + `kalamaps_pruner`: continuous per-device pump, parallel catch-up,
  fair scheduler, eviction tombstones
- Worker adoption of the control-plane DB face (`km_workers`/`km_jobs`:
  heartbeats, job claim, settings snapshot)
- Traffic map — the H3 cell statistics tool (speed, direction, density)
- Traffic-map cell inspector — tap-to-pin card with a windrose from
  `km_h3_agg_by_dir`
- Route analysis — speed and clock-face timing folded along an OSRM route
- Travel-time isochrones (reachability)
- Settings & control plane — per-service settings, job queue, LOD tier editor,
  system observability
- Settings area works on phones; notices module (session/connection banners)
- Per-device processing consent (opt-in pipelines, opt-out purges)
- Infrastructure cleanup — GeoServer, MobilityDB, Trackintel, Nginx removed;
  fuposta integrated; Tailwind as a build dependency

## In Progress

- Device info tooltips and map style switching
- Performance optimisations (PostGIS tuning, server caching)
- UI enhancements (device grouping)
- Comprehensive test coverage & user documentation

## Planned

- Fog-of-war coverage layer — points served via the `km_pruned` MVT path,
  isolated per device and date range
- Flow-direction layer — nullschool-style particle advection per direction bin
- Mobility analysis — remains a side branch, not wired in
