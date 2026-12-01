<h1 align="center">
  <img src="docs/assets/kalamaps-logo-white.svg" alt="KalaMaps: Mapping your Adventure, one Track at a Time!" width="100%">
</h1>

![KalaMaps: every stored GPS point at once, coloured by speed](docs/screenshots/map.png)

KalaMaps is a Traccar add-on that puts your entire position history on screen at once: a zoom-adaptive point map built for big datasets (tested to 20 million points), with statistics tools and trip replay on top.

## Key Features

- Full dataset: every historical GPS point at once, not just recent positions
- High-performance WebGL rendering (DeckGL + MapLibre GL)
- Traffic map: per-H3-cell speed, direction, and density statistics
- Travel-time isochrones and route analysis
- Trip replay
- Live position updates via WebSocket alongside the history

Built on SvelteKit 5 + PostgreSQL/PostGIS + H3, with Python data-plane services, all under Docker Compose.

## Getting Started

See the [documentation site](https://kalabint.github.io/KalaMaps/) (source in [`docs/`](./docs/)) for installation, deployment, data flow, and architecture.

## License

KalaMaps is licensed under the **Apache License 2.0**. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
Traccar is a separate project under its own Apache-2.0 license; KalaMaps talks to it over its HTTP API.


Routing needs an OSRM instance you control: set `PUBLIC_OSRM_BASE_URL`. There is no default, because the public OSRM demo servers do not permit this kind of use.

`PUBLIC_OSRM_BASE_URL` is not set by default. To use routing, set it in `.env`.
