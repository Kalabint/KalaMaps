<h1 align="center">
  <img src="docs/assets/logo.svg" alt="" width="150"><br>
  KalaMaps
</h1>

<p align="center">Mapping your Adventure, one Track at a Time!<br>In the works since February 2022</p>

<!-- The wide logo, not shown for now: docs/assets/kalamaps-logo-white.svg -->

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/map.png">
  <img alt="KalaMaps: years of tracks at once, coloured by speed" src="docs/screenshots/map-bright.png">
</picture>

KalaMaps puts your entire position history on screen at once: a zoom-adaptive point map built for big datasets (tested to 20 million points), with statistics tools and trip replay on top. It takes different data sources: preferably Traccar and phones over the OsmAnd protocol, but also GPX and GeoJSON files.

## Key Features

- The whole history at once, not just recent positions; the points are thinned to what a zoom level can show, down to 8 m
- High-performance WebGL rendering (DeckGL + MapLibre GL)
- Traffic map: per-H3-cell speed, direction, and density statistics
- Travel-time isochrones and route analysis
- Trip replay
- A drive as a picture or short video to send (story, square, transparent sticker picture), drawn in the browser; the device's name, the places and an OpenStreetMap map behind the line each a switch, coordinates when switched on
- Live position updates via WebSocket alongside the history, with the likely way ahead from earlier drives
- Share links any user can make for a device or a drive, with a time limit, a password and a switch for each thing the page shows
- Named places, and a month or year in review
- GPX, GeoJSON, Google Timeline and KalaMaps' own exports [imported](docs/import.md) into a device's history
- Access keys, a described [HTTP API](docs/api.md) and an MCP server for assistants

Built on SvelteKit 2 (Svelte 5) + PostgreSQL/PostGIS + H3, with Python data-plane services, all under Docker Compose.

## Try it

Four made-up people with half a year of drives, statistics and live movement, without a Traccar:

```bash
docker compose -p kalamaps_demodata -f docker-compose.yml -f demo/docker-compose.demo.yml up -d --build
```

Then open `http://<your-host>:27195` and log in as `demo` / `kalamaps-demo`. See [demo/README.md](demo/README.md).

## Quick Start

Needs Docker with Compose. Positions come from a Traccar server, from phones and trackers that send to KalaMaps over the OsmAnd protocol, or from track files.

```bash
git clone https://github.com/Kalabint/KalaMaps.git
cd KalaMaps
cp .env.template .env    # set KM_ADMIN_PASSWORD and POSTGRES_PASSWORD
docker compose up -d
```

Open `http://<your-host>:27155`, log in as the seeded admin, and add your Traccar server or a phone under **Settings → Connections**. Plain HTTP works as is; behind an HTTPS proxy set `KM_TRUSTED_PROXIES` (see [Deployment](docs/deployment.md)).

Directions on the map, and Route analysis along them, need your own OSRM server: set `PUBLIC_OSRM_BASE_URL` in `.env` to the address that serves `/routed-car`, `/routed-bike` and `/routed-foot`.

## What leaves your network

The browser loads the base map from `tiles.openfreemap.org`, which sees the area looked at, mostly where your devices are, and sends the text of an address search to `nominatim.openstreetmap.org`. Both also see the browser's IP address and the page's origin. Both hosts are fixed: no setting changes or switches off either. Details: [Deployment](docs/deployment.md#what-leaves-your-network).

## Documentation

See the [documentation site](https://kalabint.github.io/KalaMaps/) (source in [`docs/`](./docs/)) for installation, deployment, data flow, and architecture.

## Pitfalls

- `km_pruned` is the archive: once `km_positions` rolls it is the only full record. [`pruner/schema.sql`](pruner/schema.sql), [`docs/backups.md`](docs/backups.md)
- fuposta's port 5000 has no authentication. [`docker-compose.yml`](docker-compose.yml), [`docs/deployment.md`](docs/deployment.md)
- Never bound a Traccar `/api/positions` read by `limit`: older Traccar ignores it and runs out of memory. [`loader/loader.py`](loader/loader.py) (`probe_earliest`, `fetch_window`)
- Pin the compose project on a host with other compose projects: an unpinned `exec` can reach a same-named service elsewhere. [`AGENTS.md`](AGENTS.md)
- A `km_tiers` edit reaches the tiles only after a webservice restart, and needs a `pruner.backfill`. [`kalamapsDb.ts`](kalaMaps_webservice/src/lib/server/storage/kalamapsDb.ts), [`docs/design/lod-tier-ladder.md`](docs/design/lod-tier-ladder.md)
- Switching a device's statistics off takes effect at the ingestor's next device scan, not at the switch: its cells are then remade without it, one by one. [`ingestor.sql`](future_position_stats/ingestor.sql) (`km_h3_drop`), [`docs/design/h3-light-heavy-mode.md`](docs/design/h3-light-heavy-mode.md)
- Backups leave out the derived H3 tables; a restore rebuilds them. [`backup_tool/backup_script.sh`](backup_tool/backup_script.sh), [`docs/backups.md`](docs/backups.md)

## Development

Setup, tests and conventions are in the [development guide](docs/development.md). Developed agent-assisted. Commit messages are kept plain (subject + body); see `.githooks/commit-msg`.

## License

KalaMaps is licensed under the **Apache License 2.0**. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
