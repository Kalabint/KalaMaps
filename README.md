# KalaMaps

An advanced Traccar add-on that visualizes all GPS datapoints simultaneously. Built with SvelteKit and DeckGL for high-performance rendering of large datasets.

## Key Features
- Visualize all historical GPS datapoints at once
- High-performance rendering with DeckGL and WebGL
- Real-time data updates via WebSocket
- Vector tile optimization for smooth map interaction
- H3 hexagonal statistics and heatmaps

## Quick Start
See the [documentation site](https://kalabint.github.io/KalaMaps/) — source in [`docs/`](./docs/) — for installation guides, data flow, and architecture details.

## Technology Stack
- **Frontend**: SvelteKit 5, TypeScript, DeckGL, MapLibre GL
- **Backend**: Node.js, Traccar integration
- **Database**: PostgreSQL with PostGIS extensions
- **Infrastructure**: Docker Compose
