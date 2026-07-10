---
title: Troubleshooting
nav_order: 7
---

# Troubleshooting

## "Invalid state - possible CSRF attack" on login

**Cause:** `NODE_ENV=production` over HTTP. Production mode marks cookies `Secure`, so the state cookie is not sent back on the OIDC callback.

**Fix:** Set `NODE_ENV=development` in the root `.env` and restart the webservice — see the [environment rule](deployment.md#environment).

```bash
docker compose restart kalamaps_webservice
```

## Login redirects but nothing happens / blank page after callback

**Cause:** `OIDC_TOKEN_URL` or `OIDC_USERINFO_URL` is using the external host IP instead of the internal Docker hostname.

**Fix:** These must use `http://traccar_server:8082`:

```env
OIDC_TOKEN_URL=http://traccar_server:8082/api/oidc/token
OIDC_USERINFO_URL=http://traccar_server:8082/api/oidc/userinfo
```

## Map loads but no GPS tracks appear

**Possible causes:**

1. **`km_pruned` is empty** — the loader and pruner services fill it continuously;
   on a fresh install they first have to work through the position backlog. Check
   their progress:
   ```bash
   docker compose logs --tail 20 kalamaps_loader kalamaps_pruner
   ```

2. **Time window** — the default time window is 14 days. If all data is older, extend the range in the date panel (or via `t_start` in the URL).

3. **Device authorisation** — verify the logged-in user owns the device in Traccar.

## PostGIS init errors / missing tables

Reset the database (destroys all data):

```bash
docker compose down && rm -rf postgis/data && docker compose up -d
```

This destroys `kalamaps_db` — including `km_positions` and `km_pruned`, whose history beyond Traccar's own retention cannot be refetched. Take a [backup](backups.md) first; it keeps both. Wait for all services to reach `healthy` before accessing the UI.

## Connection refused from webservice to PostGIS or Traccar

Check that service names in `.env` match the container names in `docker-compose.yml`:

- PostGIS: `POSTGRES_HOST=kalamaps_postgis`
- Traccar internal: `traccar_server` (for OIDC token/userinfo URLs)

## H3 stats not showing / reachability returns empty

The fuposta service's ingestor may not have processed data yet. Check its logs:

```bash
docker compose logs kalamaps_fuposta
```

H3 stats are built from `km_pruned` — if the loader/pruner haven't filled it yet, or the ingestor hasn't run, stats will be empty. The ingestor runs continuously; on first run it processes the full backlog before stats appear — check its logs for progress.

## Webservice won't start after config change

If `docker compose restart` doesn't pick up changes, rebuild:

```bash
docker compose up -d --build --no-cache kalamaps_webservice
```
