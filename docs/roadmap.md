---
title: Roadmap
nav_order: 9
---

# Roadmap

## Completed

- Authentication & user management, KalaMaps-owned local accounts, optional
  Traccar OIDC with approval-mode whitelisting, per-user device grants, audit log
- Connection Sync, provisions users and device grants from the Traccar roster
- Interactive WebGL map (MapLibre GL + DeckGL) with live WebSocket updates
- Vector tile endpoint (MVT, dynamic density) and historical track rendering
- Data-plane services live, `kalamaps_loader` (REST ingestion) + `kalamaps_pruner`: continuous per-device pump, parallel catch-up,
  fair scheduler, eviction tombstones
- Worker adoption of the control-plane DB face (`km_workers`/`km_jobs`:
  heartbeats, job claim, settings snapshot)
- Traffic map, the H3 cell statistics tool (speed, direction, density)
- Traffic-map Flow view, moving streams per direction at the usual speed
- Base map in dark, bright or the app's mode, with lines and points edged where the dark
  ground would swallow them
- Traffic-map cell inspector, tap-to-pin card with a windrose from
  `km_h3_agg_by_dir`
- Route analysis, speed and clock-face timing folded along an OSRM route
- Travel-time isochrones (reachability), a mode on `/map`
- Fog of war, an overlay on `/map` over the picked devices and range, drawn
  from the track tiles
- Track heatmap as a `/map` tool, rasterised from `/api/heat`
- Layers panel on `/map`: the track cloud as a toggle, the tools (Fog of war,
  Heatmap, Traffic map, Travel-time, Passes) as a list
- Trip replay, with speed and RPM gauges
- Trip share links, token-based public replay with minimal data on the socket;
  managed under Settings, and made by any user from a device's card or a drive
- A drive as a picture, drawn in the browser
- Named places, on the map, in drives, in Pulse and, by a switch, on share links
- Messages when a device arrives, leaves, falls silent or runs low, to a webhook
  or an ntfy topic
- A month or a year in review
- Import of track files into a device's history, the files kept in the database
- Access keys, the API description and the MCP server
- Demo stack with simulated people, no Traccar needed
- Pulse, Drives and Passes, the drive-level statistics tools; Passes is a
  `/map` tool
- Live delta and live groove, a live drive against all history on its road
- Forecast of a live drive along the roads of earlier ones
- Settings & control plane, per-service settings, job queue, LOD tier editor,
  system observability
- Settings area works on phones; notices module (session/connection banners)
- Per-device processing consent (opt-in pipelines, opt-out purges)
- Infrastructure cleanup, GeoServer, MobilityDB, Trackintel, Nginx removed;
  fuposta integrated; Tailwind as a build dependency

## In Progress

- Device info tooltips and map style switching
- Performance optimisations (PostGIS tuning, server caching)
- UI enhancements (device grouping)
- Comprehensive test coverage & user documentation

## Planned

- Mobility analysis, a side branch, not wired into the main stack
