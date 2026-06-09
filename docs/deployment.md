---
title: Deployment
nav_order: 6
---

# Deployment Guide

## Production Stack

The production stack is defined in `docker-compose.yml` with overrides in `docker-compose.prod.yml`.

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d
```

## Environment

Set `NODE_ENV=production` only when serving over HTTPS. With `production`, session cookies are marked `Secure` — they will not be sent over plain HTTP and the OIDC flow will break.

For HTTP-only deployments (internal/dev), keep `NODE_ENV=development`.

## Ports

| Service | External Port | Internal Port |
|---------|--------------|---------------|
| `kalamaps_webservice` | 27155 | 3000 |
| `traccar_server` | 27889 (web), 5056 (tracking) | 8082, 5056 |
| `kalamaps_postgis` | 5445 | 5432 |

## HTTPS / Reverse Proxy

KalaMaps does not include a reverse proxy. Put your own (Traefik, nginx, Caddy) in front for HTTPS termination, pointing it at host port `27155` (container port `3000`).

## Backups

`backup_handler.sh` (host) drives `backup_script.sh` (in-container) to dump Traccar's core data, excluding the re-derivable `kalaMaps*` tables. See [Backups](backups.md) for parameters and restore steps.

## Updating

```bash
git pull
docker compose up -d --build kalamaps_webservice
```

The PostGIS init scripts in `docker-entrypoint-initdb.d/` only run on an empty data directory, so a changed script isn't picked up automatically. You usually do **not** need a full reset — the scripts are `IF NOT EXISTS`-guarded, so re-apply the changed one against the running DB:

```bash
docker exec -i kalaMaps_postgis psql -U kalamaps_user -d traccar_db \
  -f /docker-entrypoint-initdb.d/<changed-script>.sql
```

For a change to an *existing* object's definition, drop that object first, then re-run. A full wipe is the last resort — it destroys all data, including Traccar's `tc_positions`:

```bash
docker compose down && rm -rf postgis/data && docker compose up -d
```

Before a wipe, take a backup (see [Backups](backups.md)) — it preserves Traccar's data while skipping the re-derivable `kalaMaps*` tables.

## Service Health

```bash
docker compose ps        # All services should show "healthy"
docker compose logs -f kalamaps_webservice
docker compose logs -f future_position_stats
```

