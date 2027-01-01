---
title: Roadmap
nav_order: 9
---

# Roadmap

## Next

- Stabilise, fix bugs and simplify the code

## Not planned

- Photo integration
- Social features beyond sharing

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
- Traffic-map Flow view, particles walking the driven roads at the usual speed
- Base map in dark, bright or the app's mode, with lines and points edged where the dark
  ground would swallow them
- Traffic-map cell inspector, tap-to-pin card with a windrose from
  `km_h3_agg_by_dir`
- Route analysis, speed and clock-face timing folded along an OSRM route
- Travel-time isochrones (reachability), a mode on `/map`
- Fog of war, an overlay on `/map` over the picked devices and range, drawn
  from the track tiles
- Track heatmap as a `/map` tool, rasterised from `/api/heat`
- Layers panel on `/map`: one of Tracks, Heatmap, Traffic map and Travel-time,
  with Fog of war and Place names added to it; a link to the Traffic map in Flow
  has `traffic=flow`
- Device card on `/map`, with the values each user picks; device lists grouped by server
- Trip replay, with speed and RPM gauges
- Trip share links, token-based public replay with minimal data on the socket;
  managed under Settings, and made by any user from a device's card or a drive
- A drive as a picture, drawn in the browser
- Named places, on the map, in drives, in Pulse and, by a switch, on share links
- A month or a year in review
- Import of track files into a device's history, the files kept in the database
- Access keys, the API description and the MCP server
- Demo stack with simulated people, no Traccar needed
- Pulse and Drives under Insights, the drive-level tools; Passes on `/map`
- Live delta and live groove, a live drive against all history on its road
- Forecast of a live drive along the roads of earlier ones
- Zoom in every chart of a drive or route, down to the single recorded values
- The rules of the position filter and of the drives as settings
- Export of a device with every stored position; a backup restored beside the live
  database, checked, then switched
- Server-side caches for tiles, statistics and finished drives; indexes per zoom level
- Settings & control plane, per-service settings, job queue, LOD tier editor,
  system observability
- Settings area works on phones; notices module (session/connection banners)
- Per-device choice of what is loaded and whether it counts in the statistics;
  switching the statistics off removes the device from them
