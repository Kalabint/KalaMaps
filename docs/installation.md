---
title: Installation
nav_order: 3
---

# Installation

To look around first, [the demo stack](https://github.com/Kalabint/KalaMaps/blob/main/demo/README.md) fills a throwaway KalaMaps with the drives of four simulated people and two taxis and needs no Traccar. A KalaMaps without any device also offers them itself: **Try it with demo data** (administrators), removed again with **Remove demo data**.

## Prerequisites

- Docker Compose 2.24 or newer
- Something that delivers positions: a Traccar server (KalaMaps talks to it over its HTTP API), phones and trackers that send over the [OsmAnd protocol](design/osmand-ingest.md), or [track files](import.md)
- **Resources:** Light. A small setup, 4 devices pinging every 5 minutes for a couple of years, about a million positions, runs comfortably on **~2 GB of RAM and 2 cores**, with under a gigabyte of database. It fills the map but not the traffic statistics, which only count positions at most 30 seconds apart. A heavier install (several devices, frequent pings, years of history, into the low millions of points) still sits around **~8 GB of RAM** and a few gigabytes of disk. Raw positions cost about 0.5 GB per million (measured), and the H3 statistics grow with how much ground you cover, not how often you ping. The CPU mostly idles, with short spikes while the pipeline services work through a backlog, and it scales well past personal use.

## 1. Clone the repository

```bash
git clone https://github.com/Kalabint/KalaMaps.git
cd KalaMaps
```

## 2. Configure environment variables

One `.env` file at the repo root; Docker Compose feeds it to every service:

```bash
cp .env.template .env
```

Edit the copy:

- `KM_ADMIN_USERNAME` / `KM_ADMIN_PASSWORD`: seed the initial admin account, once, when `km_users` is empty. The template's password is used as it stands, so change it before the first start. With the two removed, the login page asks whoever opens it first to create the admin account.
- `KM_REGISTRATION`: allow self-registration of non-admin accounts on the login page (default `false`). The Self-registration setting overrides it once saved.
- `POSTGRES_PASSWORD` (and the other `POSTGRES_*` vars): change from the template default before the first start, which writes them into the database. Changed later in `.env` alone, they lock the services out.
- `TRACCAR_URL`: the Traccar REST base, used only for the device import at a login through environment-configured `OIDC_*`; a connection registered in step 5 carries its own address. The template default `http://traccar_server:8082` resolves only when a Traccar container of that name shares the `kalamaps_backend` network; otherwise set your own Traccar's host and port.
- `NODE_ENV`: cookies do not depend on it (plain-HTTP access works with either value); see the [environment rule](deployment.md#environment).
- `OIDC_*`: **optional**, only needed if you want Traccar as an OIDC identity provider next to local login. See [Identity & Access](design/identity-and-access.md).

## 3. Start services

```bash
docker compose up -d
docker compose ps   # all services should reach "healthy"
```

## 4. First login

Navigate to `http://<your-host>:27155` and log in as the seeded admin (`KM_ADMIN_USERNAME` / `KM_ADMIN_PASSWORD`). If `KM_REGISTRATION` allows it, other users can self-register on the login page.

## 5. Connect Traccar

Under **Settings → Connections**, press **Connect Traccar**. The guide takes Traccar's address (as a container reaches it: for a Traccar on the same machine the LAN address, not `localhost`), links to Traccar's token page, tests the token you paste (Traccar version, the user it reads as, the devices it sees, its expiry date), saves the connection and offers the first sync, which provisions devices, users and device grants from the Traccar roster. **Add by form** opens every field at once. A token close to its expiry is flagged in the list, with **Renew token** starting the guide for that connection.

## Database initialisation

PostGIS initialises automatically on first start from scripts in `postgis/build/docker-entrypoint-initdb.d/` (PostGIS, H3, and tdigest extensions). The KalaMaps schema itself (`km_positions`, `km_pruned`, the `km_h3_*` statistics, plus the registry/auth tables) is created idempotently by the services on startup: the webservice, loader, pruner and h3 ingestor each bootstrap the tables they own.

## Loading data

Loading is demand-driven per device:

1. Devices arrive from a sync switched off, and you are prompted right there for what to load: **Everything** or **Last N days**, and whether to use them for the statistics. Both are per-device settings (History, Statistics) under **Settings → Stored data** afterwards.
2. The **loader** then pages that range from Traccar into `km_positions` (despiking inline), the **pruner** derives the `km_pruned` LOD archive, and the **H3 ingestor** fills the `km_h3_*` statistics continuously. The **Progress** column of **Stored data** shows how far loader and pruner are.

## Going to production

HTTPS, updating, ports, and backups are covered in the [Deployment Guide](deployment.md).
