---
title: Development
nav_order: 5
---

# Development Guide

## Prerequisites

- Node.js 26 (the version the image runs)
- Docker + Docker Compose
- Git

## Local Setup

```bash
git clone https://github.com/Kalabint/KalaMaps.git
cd KalaMaps
```

## Webservice Development

```bash
cd kalaMaps_webservice
npm install
npm run dev        # Dev server on port 5173 with hot reload
```

The dev server runs the server routes itself and needs the stack's database: set `POSTGRES_HOST=localhost` and `POSTGRES_PORT=5446` (plus the other `POSTGRES_*` values) in `kalaMaps_webservice/.env`. Only `/ws/traccar` is proxied, to a built server on `localhost:3005`. Run the stack alongside:

```bash
docker compose up -d   # from repo root
```

### Useful commands

```bash
npm run check      # TypeScript + Svelte type checking
npm run lint       # ESLint + Prettier check
npm run format     # Auto-format with Prettier
npm test           # Run unit tests (Vitest)
npm run build      # Production build
npm run start      # Run production build on port 3000
```

## Running Tests

### Unit tests

```bash
cd kalaMaps_webservice
npm test
```

### Browser smoke test (running stack)

```bash
# once, on a stack without data: two synthetic devices (the pruner picks them up on its next tick)
docker compose exec -T kalamaps_postgis psql -U kalamaps_user -d kalamaps_db \
  < kalaMaps_webservice/tests/ui/smoke_seed.sql

NODE_PATH=<dir holding puppeteer-core> KM_CHROME=<chrome binary> \
  node kalaMaps_webservice/tests/ui/smoke.cjs [base-url]
```

It opens the map, Replay, Statistics and the device settings with a session minted in the database, selects every device, switches each overlay on and off, and fails on a console error, a failed request, or a host contacted besides the app and its base map. The unit tests, the type check and the build do not load the map; this does. The other scripts in `tests/ui/` check single behaviours the same way.

### Shell integration tests (from repo root)

```bash
bash kalaMaps_webservice/tests/shell/basic_setup_tests.sh    # Test users + OIDC flow + health
bash kalaMaps_webservice/tests/shell/test_oidc_flow.sh       # OIDC flow
bash kalaMaps_webservice/tests/shell/test_oidc_security.sh   # Security tests
bash kalaMaps_webservice/tests/shell/test_mvt_filtering.sh   # MVT filtering/security tests
```

## Project Structure

```
src/
├── routes/
│   ├── +page.svelte / .server.ts   # Login page (local accounts, optional OIDC, registration)
│   ├── auth/                   # OIDC start, callback, logout
│   ├── api/health/             # Public health check
│   └── (protected)/            # All auth-gated routes
│       ├── +layout.server.ts   # Session validation
│       ├── map/                # Main map page
│       ├── statistics/         # Stats hub: route-analysis, drives, live-delta, vehicle
│       ├── trip-replay/        # Historical trip playback (page)
│       ├── settings/           # Connections, devices, users, services, system, preferences, shares
│       └── api/
│           ├── v1/mvt/         # Vector tile endpoint
│           ├── devices/        # Device list
│           ├── h3-cells/       # H3 stats tiles
│           ├── fuposta/        # Proxy to the Python stats service (query)
│           ├── reachability/, predict-path/, route-eta/, route-stats/  # fuposta proxies
│           ├── trip-replay/    # Trip replay data endpoint
│           ├── live-bridge/    # Recent-positions seed for the live trail
│           └── jobs/, settings/, status/, tiers/  # Control plane (admin)
├── lib/
│   ├── components/
│   │   ├── map/                # MapShell, DeckGLOverlay, panels, gauges
│   │   ├── stats/              # Stats tool menu, sheet, route charts
│   │   ├── SidebarLayout.svelte / NavRail.svelte
│   │   └── TopBar.svelte / BottomMenu.svelte
│   ├── notices/                # Session/connection notice banner
│   ├── server/
│   │   ├── security/           # session.ts, permissions.ts, password, audit, redirect
│   │   ├── storage/            # kalamapsDb.ts (shared pg pool), queries/mvt.ts
│   │   ├── config/             # km_settings keys + typed access
│   │   ├── h3Resolution.ts     # Zoom → H3 resolution
│   │   ├── fupostaProxy.ts     # Proxy to the Python service
│   │   └── connections.ts, devices.ts, users.ts, jobs.ts, …  # Flat domain modules
│   ├── shared/                 # Client/server-shared code (cookies, units, relay resolution)
│   ├── stores/                 # Svelte stores (devices, viewState, ui, h3HeatmapStore)
│   ├── utils/
│   │   ├── viewport/ViewportManager.ts  # Map movement state machine
│   │   ├── follow/             # Follow-camera engine
│   │   ├── live/               # Live WebSocket processing
│   │   └── mapInit.ts, viewStateUrl.ts, tileCache.ts, …
│   ├── types/                  # Shared TypeScript types
│   └── publicConfig.ts         # Client-safe config (map style URL, throttles)
```

## Key Conventions

### Authentication

Every request is gated in `hooks.server.ts` by validating the `km_session`
cookie against `kalamaps_db`. Device-scoped endpoints call
`authorizeDevices()` / `requireDeviceAccess()` from
`$lib/server/security/permissions.ts`; admin endpoints call `requireAdmin()`
from the same module. `lib/server/` mirrors Traccar's layout: `security/`,
`storage/`, `config/`, and flat domain modules.

### Database

Use the shared pool from `$lib/server/storage/kalamapsDb.ts`. Never create a new `pg.Pool` in a route handler.

### Map pages

Map pages use `MapShell.svelte` for lifecycle management. Pass an `onmapready` callback that returns an optional cleanup function. UI overlays go in the `overlay` snippet; sidebar/panels go in the `children` snippet via `SidebarLayout.svelte`.

### Environment

`NODE_ENV` does not affect cookies, see the [environment rule](deployment.md#environment).

## Database Access

```bash
docker compose exec kalamaps_postgis psql -U kalamaps_user -d kalamaps_db
```

To reset the database (destroys all data), see [Troubleshooting](troubleshooting.md#postgis-init-errors--missing-tables).
