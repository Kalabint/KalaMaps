# KalaMaps Web Service

The SvelteKit 2 (Svelte 5) frontend and Node.js API of [KalaMaps](../README.md): the map, statistics and trip-replay pages and the vector-tile and live-data endpoints behind them.

```bash
npm install
npm run dev
```

The dev server is `http://localhost:5173` (`https` when `localhost-key.pem` and `localhost.pem` exist in this directory). It needs the stack's database: see the [development guide](../docs/development.md) for that, for tests and lint, and [Deployment](../docs/deployment.md) for production.
