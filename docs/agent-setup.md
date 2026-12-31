---
title: Setup by an AI assistant
nav_order: 3
---

# Setting up KalaMaps as an AI assistant

For an assistant with a shell on the machine that will run KalaMaps. It adds to [Installation](installation.md) what an assistant has to ask, check and leave alone.

## Ask the user first

- **Where do positions come from?** A Traccar server (its address), phones, track files, or only the demo data to look around.
- **Who opens it from where?** Only the home network over plain http, or also from outside over HTTPS (host name, and the address of the reverse proxy).
- **How much history** should be loaded, everything or the last N days, and should it count in the statistics?
- **Directions on the map?** Only with an OSRM server of their own (its address).

## Check the machine

```bash
docker compose version   # 2.24 or newer: the compose file uses env_file with required: false
docker compose ls        # a project named like the checkout's folder must not exist yet
ss -ltn | grep -E ':(27155|5446) '   # must print nothing
```

Memory and disk: [Installation](installation.md#prerequisites). The database lies in `postgis/data` inside the checkout, so the checkout's disk is the one that fills.

## Install

```bash
git clone https://github.com/Kalabint/KalaMaps.git
cd KalaMaps
cp .env.template .env && chmod 600 .env
```

Set these in `.env` before the first start:

- `KM_ADMIN_PASSWORD` and `POSTGRES_PASSWORD`: two generated ones (`openssl rand -hex 16`). Both are taken once, when the database is made; a later change in `.env` changes neither.
- `PUBLIC_OSRM_BASE_URL`, if there is an OSRM server.
- `KM_TRUSTED_PROXIES`, if there is an HTTPS proxy: the proxy's own address, never a Docker range ([why](deployment.md#request-identity-behind-a-proxy)). The proxy has to pass `/ws/traccar` on as a WebSocket.
- Leave `ORIGIN`, `PROTOCOL_HEADER` and `HOST_HEADER` unset. `OIDC_*` and `TRACCAR_URL` are for a login through Traccar, not for its positions.

```bash
docker compose up -d --build
docker compose ps
curl -fsS http://localhost:27155/api/health | head -3
```

All five services become `healthy`; `kalamaps_fuposta` is last, it waits for the pruner's tables. Then tell the user the address (`http://<the machine's LAN address>:27155`), the user name and the password from `.env`.

## Connect the positions

The user does this in the app: programs have no write access. Do not ask for a Traccar token in the chat.

- **Traccar:** Settings → Connections → **Connect Traccar**, then the sync. The address must be reachable from inside a container: not `localhost`, but the host's LAN address, or Traccar's service name once both share a network (`docker-compose.override.yml`: network `kalamaps_backend` with `external: true`). Devices arrive switched off; the app asks what to load.
- **Phones:** Settings → Devices, add one, scan the QR code with Traccar Client. The address in it must be one the phone also reaches away from home.
- **Files:** Settings → Stored data → **Import tracks** ([formats](import.md#formats)).
- **Demo data:** **Try it with demo data** in the device list on the map, as long as there is no device.

## Check that positions arrive

```bash
docker compose logs --tail 20 kalamaps_loader kalamaps_pruner
docker compose exec kalamaps_postgis psql -U kalamaps_user -d kalamaps_db -c \
  "SELECT (SELECT count(*) FROM km_positions) AS loaded, (SELECT count(*) FROM km_pruned) AS on_the_map"
```

The map shows the last year at first; older tracks need a longer range in its date panel. More: [Troubleshooting](troubleshooting.md).

## Leave alone

- `postgis/data` is the database. Deleting it to start clean also deletes history that Traccar may no longer have: only on the user's word, after a [backup](backups.md).
- A changed `.env` needs `docker compose up -d`; `restart` keeps the old values.
- Update only when the user asks, with a backup before: [Updating](deployment.md#updating).

## Afterwards

An access key (Settings → Access keys) lets you read positions, drives and statistics over [HTTP or MCP](api.md). To change the code, read [`AGENTS.md`](https://github.com/Kalabint/KalaMaps/blob/main/AGENTS.md) first.

## Pitfalls

- `km_pruned` is the archive: once `km_positions` rolls it is the only full record. [`pruner/schema.sql`](https://github.com/Kalabint/KalaMaps/blob/main/pruner/schema.sql), [`docs/backups.md`](backups.md)
- fuposta's port 5000 has no authentication. [`docker-compose.yml`](https://github.com/Kalabint/KalaMaps/blob/main/docker-compose.yml), [`docs/deployment.md`](deployment.md)
- Never bound a Traccar `/api/positions` read by `limit`: older Traccar ignores it and runs out of memory. [`loader/loader.py`](https://github.com/Kalabint/KalaMaps/blob/main/loader/loader.py) (`probe_earliest`, `fetch_window`)
- Pin the compose project on a host with other compose projects: an unpinned `exec` can reach a same-named service elsewhere. [`AGENTS.md`](https://github.com/Kalabint/KalaMaps/blob/main/AGENTS.md)
- A `km_tiers` edit reaches the tiles only after a webservice restart, and needs a `pruner.backfill`. [`kalamapsDb.ts`](https://github.com/Kalabint/KalaMaps/blob/main/kalaMaps_webservice/src/lib/server/storage/kalamapsDb.ts), [`docs/design/lod-tier-ladder.md`](design/lod-tier-ladder.md)
- Switching a device's statistics off takes effect at the ingestor's next device scan, not at the switch: its cells are then remade without it, one by one. [`ingestor.sql`](https://github.com/Kalabint/KalaMaps/blob/main/future_position_stats/ingestor.sql) (`km_h3_drop`), [`docs/design/h3-light-heavy-mode.md`](design/h3-light-heavy-mode.md)
- Backups leave out the derived H3 tables; a restore rebuilds them. [`backup_tool/backup_script.sh`](https://github.com/Kalabint/KalaMaps/blob/main/backup_tool/backup_script.sh), [`docs/backups.md`](backups.md)
