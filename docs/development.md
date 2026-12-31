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
npm run lint       # Prettier check + ESLint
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

Python services, from the repo root, with the tooling venv of [the git hooks](https://github.com/Kalabint/KalaMaps/blob/main/.githooks/README.md) (tests that need PostGIS skip without it):

```bash
.venv/bin/python -m pytest -rs loader/tests pruner/tests future_position_stats/tests tests
```

### Browser smoke test (running stack)

```bash
# once, on a stack without data: two synthetic devices (the pruner picks them up on its next tick)
docker compose exec -T kalamaps_postgis psql -U kalamaps_user -d kalamaps_db \
  < kalaMaps_webservice/tests/ui/smoke_seed.sql

NODE_PATH=<dir holding puppeteer-core> KM_CHROME=<chrome binary> \
  node kalaMaps_webservice/tests/ui/smoke.cjs [base-url]
```

It opens the map, Replay, Insights and the device settings with a session minted in the database, selects every device, switches each overlay on and off, and fails on a console error, a failed request, or a host contacted besides the app and its base map. The unit tests, the type check and the build do not load the map; this does. The other scripts in `tests/ui/` check single behaviours and expect recorded drives.

### Shell integration tests

The OIDC and tile permission scripts need a Traccar test instance with OIDC and create users and devices in it: see their [README](https://github.com/Kalabint/KalaMaps/blob/main/kalaMaps_webservice/tests/shell/README_SETUP.md).

## Project Structure

Under `kalaMaps_webservice/src/`:

| Path                                           | Holds                                                                                                                                    |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `routes/`                                      | the public pages: login, `auth/` (OIDC), `tripshare/`, `api/` (health, OsmAnd receiver, share tokens)                                    |
| `routes/(protected)/`                          | what needs a session: `map/`, `insights/`, `trip-replay/`, `settings/` and `api/`                                                        |
| `lib/server/`                                  | server only: `security/`, `storage/` (the shared pool, queries), `config/` (settings keys), `api/` (access keys and MCP), domain modules |
| `lib/shared/`                                  | used by both client and server                                                                                                           |
| `lib/components/`, `lib/stores/`, `lib/utils/` | interface; the camera's state machine is `utils/viewport/ViewportManager.ts`, follow is `utils/follow/`                                  |
| `server.ts`                                    | the Node server, with the live WebSocket relay                                                                                           |

## Shared parts

A page takes these and builds none of its own. ESLint holds it: the `shared/*` rules in [`eslint-shared-parts.js`](https://github.com/Kalabint/KalaMaps/blob/main/kalaMaps_webservice/eslint-shared-parts.js), which also lists who owns each part. Paths are under `src/lib/`.

| Part                            | For                                            | File                                                                 |
| ------------------------------- | ---------------------------------------------- | -------------------------------------------------------------------- |
| `DevicePanel`                   | picking devices on a page (`onpick`, `picked`) | `components/map/DevicePanel.svelte`                                  |
| `DeviceMultiSelect`             | picking devices in a settings form             | `components/DeviceMultiSelect.svelte`                                |
| `TrackRange`                    | a track's date range and its presets           | `components/insights/TrackRange.svelte`, `utils/trackRangePreset.ts` |
| `KmDateInput`                   | one date in a form                             | `components/KmDateInput.svelte`                                      |
| `LodTrackLoader`, `zoomBracket` | level of detail and refetch by zoom            | `utils/follow/trackLod.ts`                                           |
| `createBurstDebounce`           | a debounce (`maxWaitMs` Infinity: a plain one) | `utils/follow/refineScheduler.ts`                                    |
| `haversineM`, `haversineKm`     | distance on the globe                          | `utils/routeGeometry.ts`                                             |
| date forms                      | every date and clock time shown                | `utils/dateLabels.ts`                                                |
| `Sheet`, `askConfirm`           | a sheet, a question before an action           | `components/Sheet.svelte`, `confirm/store.ts`                        |

The zoom rule sees a handler written inline in `.on(...)`, not one passed by name.

## Key Conventions

### Authentication

Every request is gated in `hooks.server.ts` by validating the session
cookie ([name](design/identity-and-access.md)) against `kalamaps_db`, or an [access key](api.md) on a route listed in
`lib/server/api/catalog.ts`. Device-scoped endpoints call
`authorizeDevices()` / `requireDeviceAccess()` from
`$lib/server/security/permissions.ts`; admin endpoints call `requireAdmin()`
from the same module.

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
