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
