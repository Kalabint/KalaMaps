---
title: Development
nav_order: 5
---

# Development Guide

## Prerequisites

- Node.js 20+
- Docker + Docker Compose
- Git

## Local Setup

```bash
git clone <repo-url>
cd KalaMaps
```

## Webservice Development

```bash
cd kalaMaps_webservice
npm install
npm run dev        # Dev server on port 5173 with hot reload
```

The dev server proxies API requests to the running Docker stack, so you need the stack running alongside:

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

### Shell integration tests (from repo root)

```bash
bash kalaMaps_webservice/tests/shell/basic_setup_tests.sh    # Test users + OIDC flow + health
bash kalaMaps_webservice/tests/shell/test_oidc_flow.sh       # OIDC flow (8 tests)
bash kalaMaps_webservice/tests/shell/test_oidc_security.sh   # Security tests
bash kalaMaps_webservice/tests/shell/test_mvt_filtering.sh   # MVT filtering/security tests
```

## Project Structure

```
src/
├── routes/
│   ├── auth/                   # OIDC login, callback, logout
│   ├── api/health/             # Public health check
│   └── (protected)/            # All auth-gated routes
│       ├── +layout.server.ts   # Session validation
│       ├── map/                # Main map page
│       ├── h3-stats/           # H3 statistics dashboard
│       ├── travel-time/        # Reachability isochrones (page)
│       ├── trip-replay/        # Historical trip playback (page)
│       ├── settings/           # Settings / admin page (OIDC, H3, user management)
│       ├── dev/                # Dev tools (active only when dev flag is set)
│       └── api/
│           ├── v1/mvt/                # Vector tile endpoint
│           ├── devices/               # Device list
│           ├── h3-cells/              # H3 stats tiles
│           ├── h3-resolution-config/  # H3 resolution config
│           ├── fuposta/               # Proxy to Python service (query)
│           ├── reachability/          # Reachability proxy
│           ├── predict-path/          # Path prediction proxy
│           ├── route-eta/             # Route ETA proxy
│           ├── trip-replay/           # Trip replay data endpoint
│           └── dev/                   # Dev endpoint (dev flag only)
├── lib/
│   ├── components/
│   │   ├── map/                # MapShell, DeckGLOverlay, panels, joysticks, gauges
│   │   ├── SidebarLayout.svelte
│   │   ├── Sidebar.svelte
│   │   ├── TopBar.svelte
│   │   └── BottomMenu.svelte
│   ├── server/
│   │   ├── db.ts               # Shared pg connection pool
│   │   ├── traccarAuth.ts      # authenticateAndAuthorize()
│   │   ├── sessionCache.ts     # Session cache
│   │   ├── h3Resolution.ts     # Zoom → H3 resolution
│   │   ├── simEngine.ts        # Live-sim engine
│   │   └── queries/mvt.ts      # MVT SQL builder
│   ├── stores/                 # Svelte stores (devices, viewState, ui, search)
│   ├── utils/
│   │   ├── viewport/ViewportManager.ts  # Map movement state machine
│   │   ├── follow/             # Follow-camera engine
│   │   ├── live/               # Live WebSocket processing
│   │   ├── mapInit.ts
│   │   └── viewStateUrl.ts
│   ├── workers/                # tripReplayWorker.ts
│   ├── types/                  # Shared TypeScript types
│   └── config.ts               # Layer config, zoom breakpoints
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

Use the shared pool from `$lib/server/db.ts`. Never create a new `pg.Pool` in a route handler.

### Map pages

Map pages use `MapShell.svelte` for lifecycle management. Pass an `onmapready` callback that returns an optional cleanup function. UI overlays go in the `overlay` snippet; sidebar/panels go in the `children` snippet via `SidebarLayout.svelte`.

### Environment

`NODE_ENV=development` is required for HTTP. Production mode marks cookies `Secure`, breaking OIDC over plain HTTP.

## Database Access

```bash
docker compose exec kalamaps_postgis psql -U kalamaps_user -d kalamaps_db
```

Reset database (destroys all data):

```bash
docker compose down && rm -rf postgis/data && docker compose up -d
```
