---
title: Troubleshooting
nav_order: 7
---

# Troubleshooting

## "Invalid state - possible CSRF attack" on login

**Cause:** `NODE_ENV=production` over HTTP. Production mode marks cookies `Secure`, so the state cookie is not sent back on the OIDC callback.

**Fix:** Set `NODE_ENV=development` in both `.env` files and restart the webservice.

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

1. **Pruned tables are empty** — run the initial data population:
   ```bash
   docker exec -i kalaMaps_postgis psql -U kalamaps_user -d traccar_db < postgis/refresh_all_tables.sql
   ```

2. **Time window** — the default time window is 14 days. If all data is older, adjust `t_start` in the URL or extend the default in `config.ts`.

3. **Device authorization** — verify the logged-in user owns the device in Traccar.

## PostGIS init errors / missing tables

Reset the database (destroys all data):

```bash
docker compose down && rm -rf postgis/data && docker compose up -d
```

Wait for all services to reach `healthy` before accessing the UI.

## Connection refused from webservice to PostGIS or Traccar

Check that service names in `.env` match the container names in `docker-compose.yml`:

- PostGIS: `POSTGRES_HOST=kalamaps_postgis`
- Traccar internal: `traccar_server` (for OIDC token/userinfo URLs)

## H3 stats not showing / reachability returns empty

The `future_position_stats` service may not have processed data yet. Check its logs:

```bash
docker compose logs future_position_stats
```

H3 stats are built from `tc_positions` — if the table is empty or the service hasn't run, stats will be empty. The service runs continuously; on first run it processes the full position backlog before stats appear — check its logs for progress.

## Webservice won't start after config change

If `docker compose restart` doesn't pick up changes, rebuild:

```bash
docker compose up -d --build --no-cache kalamaps_webservice
```
