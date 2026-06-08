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

KalaMaps does not include a reverse proxy. Use your own (Traefik, nginx, Caddy) for HTTPS termination. Point it to port `27155` on the host.

Example Traefik labels (add to the `kalamaps_webservice` service in `docker-compose.yml`):

```yaml
labels:
  - "traefik.enable=true"
  - "traefik.http.routers.kalamaps.rule=Host(`maps.example.com`)"
  - "traefik.http.routers.kalamaps.tls=true"
  - "traefik.http.services.kalamaps.loadbalancer.server.port=3000"
```

## Backups

A backup script is included:

```bash
bash backup_script.sh
```

This dumps the PostgreSQL database. The `backup_handler.sh` can be scheduled via cron for automated backups.

## Updating

```bash
git pull
docker compose up -d --build kalamaps_webservice
```

If PostGIS init scripts changed, a full reset may be needed:

```bash
docker compose down && rm -rf postgis/data && docker compose up -d
```

> ⚠️ This destroys all GPS data. Only do this when you intend to re-ingest from Traccar.

## Service Health

```bash
docker compose ps        # All services should show "healthy"
docker compose logs -f kalamaps_webservice
docker compose logs -f future_position_stats
```

