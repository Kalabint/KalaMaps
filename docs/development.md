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

It opens the map, Replay, Statistics and the device settings with a session minted in the database, selects every device, switches each overlay on and off, and fails on a console error, a failed request, or a host contacted besides the app and its base map. The unit tests, the type check and the build do not load the map; this does. The other scripts in `tests/ui/` check single behaviours the same way.

### Shell integration tests (from repo root)

```bash
bash kalaMaps_webservice/tests/shell/basic_setup_tests.sh    # Test users + OIDC flow + health
bash kalaMaps_webservice/tests/shell/test_oidc_flow.sh       # OIDC flow
bash kalaMaps_webservice/tests/shell/test_oidc_security.sh   # Security tests
bash kalaMaps_webservice/tests/shell/test_mvt_filtering.sh   # MVT filtering/security tests
```

## Project Structure

Under `kalaMaps_webservice/src/`:

| Path                                           | Holds                                                                                                                                    |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `routes/`                                      | the public pages: login, `auth/` (OIDC), `tripshare/`, `api/` (health, OsmAnd receiver, share tokens)                                    |
| `routes/(protected)/`                          | what needs a session: `map/`, `statistics/`, `trip-replay/`, `settings/` and `api/`                                                      |
| `lib/server/`                                  | server only: `security/`, `storage/` (the shared pool, queries), `config/` (settings keys), `api/` (access keys and MCP), domain modules |
| `lib/shared/`                                  | used by both client and server                                                                                                           |
| `lib/components/`, `lib/stores/`, `lib/utils/` | interface; the camera's state machine is `utils/viewport/ViewportManager.ts`, follow is `utils/follow/`                                  |
| `server.ts`                                    | the Node server, with the live WebSocket relay                                                                                           |

## Key Conventions

### Authentication

Every request is gated in `hooks.server.ts` by validating the `km_session`
cookie against `kalamaps_db`, or an [access key](api.md) on a route listed in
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

## Comments on the running app

With the setting **Comments** on (Settings → System), an administrator has a bubble at the right edge of every page (also Alt+C): it takes the screen, one paints and writes on it, and Settings → Comments lists them.

The developer reads and answers them with `kalaMaps_webservice/scripts/comments.py`:

```bash
export KM_PSQL="docker exec -i <postgis container> psql -U kalamaps_user -d kalamaps_db -tAc"
cd kalaMaps_webservice
scripts/comments.py list                      # open ones
scripts/comments.py show 3 /tmp/comment-3     # all fields, the picture and the painted picture
scripts/comments.py answer 3 "fixed" --done
scripts/comments.py watch                     # a line for each new one
```

The picture is drawn from the document (the app also runs on plain http, which has no screen capture), so it can differ from the screen in small things: no focus ring, hover or selection.

## Database Access

```bash
docker compose exec kalamaps_postgis psql -U kalamaps_user -d kalamaps_db
```

To reset the database (destroys all data), see [Troubleshooting](troubleshooting.md#postgis-init-errors--missing-tables).
