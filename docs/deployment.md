---
title: Deployment
nav_order: 6
---

# Deployment Guide

## Production Stack

The stack is defined in `docker-compose.yml`.

```bash
docker compose up -d
```

## Environment

Set `NODE_ENV=production` only when serving over HTTPS. With `production`, session cookies are marked `Secure` — they will not be sent over plain HTTP and the OIDC flow will break.

For HTTP-only deployments (internal/dev), keep `NODE_ENV=development`.

## Ports

| Service | External Port | Internal Port |
|---------|--------------|---------------|
| `kalamaps_webservice` | 27155 | 3000 |
| `kalamaps_postgis` | 5446 | 5432 |

Traccar runs as a separate stack (its own compose); KalaMaps connects to it over the
network via the connections registered in `km_connections`.

## HTTPS / Reverse Proxy

KalaMaps does not include a reverse proxy. Put your own (Traefik, nginx, Caddy) in front for HTTPS termination, pointing it at host port `27155` (container port `3000`).

## Backups

`backup_handler.sh` (host) drives `backup_script.sh` (in-container) to dump `kalamaps_db`, excluding the regenerable data (`km_positions`, `km_h3_*`, `system_cursors`) — `km_pruned` and the control plane are included. See [Backups](backups.md) for parameters and restore steps.

## Updating

```bash
git pull
docker compose up -d --build kalamaps_webservice
```

The PostGIS init scripts in `docker-entrypoint-initdb.d/` only run on an empty data directory. Only the extension setup (`10-extensions.sql`, `IF NOT EXISTS`-guarded) and the role config (`05-role-config.sh`, work_mem) live there now — the loader, pruner and fuposta ingestor bootstrap their own schemas on every container start, so schema changes need no init-script step.

A data volume created by a pre-2026-07 image may still have the `timescaledb` extension in its catalog; the current image ships no timescale `.so`, so that volume will crash-loop at boot (every worker's `CREATE TABLE IF NOT EXISTS` trips timescale's DDL event triggers, and even `DROP EXTENSION timescaledb` needs the event triggers dropped first). Migrate such a volume on the OLD image (`DROP EXTENSION timescaledb CASCADE`, same for `pg_cron`) before switching, or start from a fresh volume + backup restore. To re-apply the extension script against a running DB:

```bash
docker compose exec -T kalamaps_postgis psql -U kalamaps_user -d kalamaps_db \
  -f /docker-entrypoint-initdb.d/10-extensions.sql
```

A full wipe is the last resort:

```bash
docker compose down && rm -rf postgis/data && docker compose up -d
```

It destroys `kalamaps_db` — including `km_pruned`, whose history beyond Traccar's own retention cannot be refetched. Take a backup first (see [Backups](backups.md)); it preserves `km_pruned` and the control plane while skipping the regenerable tables.

## Service Health

```bash
docker compose ps        # All services should show "healthy"
docker compose logs -f kalamaps_webservice
docker compose logs -f kalamaps_fuposta
```

