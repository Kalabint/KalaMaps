# KalaMaps

![KalaMaps — every stored GPS point at once, coloured by speed](docs/screenshots/map.png)

This project is my try to be able to see all the data in my Traccar DB simultaneously. It evolved over time from a simple Leaflet HTML file with a GeoServer backend to this full-stack environment. Because my Traccar DB already had quite a few datapoints in it (“the database must grow” is my motto), it has quite a few optimisations in it to allow for fast viewing of big datasets.

## Key Features

- Full dataset — every historical GPS point at once, not just recent positions
- High-performance WebGL rendering (DeckGL + MapLibre GL)
- H3 hexagonal statistics and heatmaps
- Trip replay with smooth follow, plus reachability isochrones
- Live position updates via WebSocket alongside the history

## Quick Start

See the [documentation site](https://kalabint.github.io/KalaMaps/) — source in [`docs/`](./docs/) — for installation, data flow, and architecture.

## Technology Stack

- **Frontend**: SvelteKit 5, TypeScript, DeckGL, MapLibre GL
- **Backend**: Node.js (SvelteKit) + a Python stats service
- **Database**: PostgreSQL 17 + PostGIS + H3
- **Infrastructure**: Docker Compose

## License

KalaMaps is licensed under the **Apache License 2.0** — see [LICENSE](LICENSE) and [NOTICE](NOTICE).
Traccar is a separate project under its own Apache-2.0 license; KalaMaps talks to it over its HTTP API.


Routing needs an OSRM instance you control: set `PUBLIC_OSRM_BASE_URL`. There is no default, because the public OSRM demo servers do not permit this kind of use.
