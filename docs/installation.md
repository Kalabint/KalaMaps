---
title: Installation
nav_order: 3
---

# Installation

## Prerequisites

- An existing Traccar installation (KalaMaps talks to it over its HTTP API)
- **Resources:** Light. A typical setup — 4 devices pinging every 5 minutes for a couple of years, about a million positions — runs comfortably on **~2 GB of RAM and 2 cores**, with under a gigabyte of database. A heavier personal install (several devices, frequent pings, years of history — into the low millions of points) still sits around **~8 GB of RAM** and a few gigabytes of disk. Raw positions cost about 0.5 GB per million (measured), and the H3 statistics grow with how much ground you cover, not how often you ping. The CPU mostly idles, with short spikes when the cron jobs run — and it scales well past personal use: tested to 100 million datapoints without issues.

## 1. Clone the repository

```bash
git clone <repo-url>
cd KalaMaps
```

The `traccar/` directory is a git submodule. The submodule init step is required.

## 2. Configure environment variables

Two `.env` files are required:

### Root `.env` (Docker Compose variables)

```env
POSTGRES_DB=kalamaps_db
POSTGRES_USER=kalamaps_user
POSTGRES_PASSWORD=your_secure_password
```

### `kalaMaps_webservice/.env` (mounted into the webservice container)

```env
# Use "development" for HTTP, "production" requires HTTPS
NODE_ENV=development

# Traccar URLs — external (browser-facing) vs internal (container-to-container)
TRACCAR_URL=http://<your-host-ip>:27889
OIDC_TOKEN_URL=http://traccar_server:8082/api/oidc/token
OIDC_USERINFO_URL=http://traccar_server:8082/api/oidc/userinfo
OIDC_CLIENT_ID=kalamaps
OIDC_CLIENT_SECRET=your_oidc_secret
OIDC_REDIRECT_URI=http://<your-host-ip>:27155/auth/callback

# Database (internal Docker network — host-published on 5445)
POSTGRES_HOST=kalamaps_postgis
POSTGRES_PORT=5432
POSTGRES_DB=kalamaps_db
POSTGRES_USER=kalamaps_user
POSTGRES_PASSWORD=your_secure_password

```

> **Note**: `OIDC_TOKEN_URL` and `OIDC_USERINFO_URL` must use `http://traccar_server:8082` (the internal Docker hostname), not the external IP. The browser-facing Traccar URL uses the external IP or domain.

## 3. Configure Traccar OIDC

In Traccar's `traccar.xml`, add the OIDC client:

```xml
<entry key='oidc.clientId'>kalamaps</entry>
<entry key='oidc.clientSecret'>your_oidc_secret</entry>
```

The redirect URI must match `OIDC_REDIRECT_URI` in the webservice `.env`.

## 4. Start services

```bash
docker compose up -d
docker compose ps   # all services should reach "healthy"
```

## 5. Access the UI

Navigate to `http://<your-host>:27155` and log in with your Traccar credentials.

## Database initialisation

PostGIS initialises automatically on first start from scripts in `postgis/build/docker-entrypoint-initdb.d/`. This includes:

- PostGIS and H3 extensions
- Pruned position tables (`kalaMaps_8m_64min` through `kalaMaps_8192m_2048min`)
- H3 statistics tables and materialized views
- pg_cron jobs for ongoing refresh

## Populating historical data

This happens automatically: the pg_cron jobs create and backfill the zoom-level tables on their first run (full history, then incremental updates), and the `future_position_stats` ingestor fills the H3 statistics continuously.

To populate immediately instead of waiting for the first scheduled run, trigger all tiers at once:

```bash
docker exec -i kalaMaps_postgis psql -U kalamaps_user -d traccar_db < postgis/refresh_all_tables.sql
```

It runs all nine zoom levels in sequence and echoes progress per table.

> **Planned:** trigger this from the Settings page (see the [Roadmap](roadmap.md)).
