---
title: Troubleshooting
nav_order: 7
---

# Troubleshooting

## "Invalid login session" on OIDC login

**Cause:** the browser did not return the `oidc_state` cookie on the callback, typically because the login started on a different host name than the one in `OIDC_REDIRECT_URI` (cookies are bound to the host).

**Fix:** start the login from the host named in `OIDC_REDIRECT_URI`. Cookie flags are decided per request, see the [environment rule](deployment.md#environment).

## Login redirects but nothing happens / blank page after callback

**Cause:** the webservice container cannot reach the OIDC issuer under its public URL. The browser is sent to the issuer URL; the container runs discovery, token exchange and userinfo against the internal base, which defaults to the issuer URL.

**Fix:** set the internal base to an address the container can reach. For a connection registered under **Settings → Connections**, that is its internal base field. When OIDC is configured through the environment, it is `OIDC_INTERNAL_BASE`:

```env
OIDC_INTERNAL_BASE=http://traccar_server:8082
```

## Traccar login button missing / "No login method is available"

**Cause:** the saved issuer differs from the `issuer` in the provider's discovery document. KalaMaps refuses the document then and hides the button. Releases before 2026-12-12 did not compare the two, so an older setup with just the Traccar address as issuer loses the button on upgrade. The webservice log names both values:

```
OIDC discovery rejected: issuer "https://traccar.example/api/oidc" differs from configured "https://traccar.example"
```

**Fix:** save the issuer exactly as the provider reports it (a trailing slash does not matter). Traccar's document is at `<traccar address>/.well-known/openid-configuration`. Traccar serves it only there, so the internal base must be set as well (see above).

Accounts are keyed by issuer. Changing only the connection gives everyone a new account at the next login, without admin rights, so move the accounts in the same transaction:

```sql
BEGIN;
UPDATE km_connections SET oidc_issuer = '<reported issuer>' WHERE oidc_issuer = '<saved issuer>';
UPDATE km_users SET oidc_issuer = '<reported issuer>' WHERE oidc_issuer = '<saved issuer>';
COMMIT;
```

No restart is needed. With OIDC configured through the environment, change `OIDC_ISSUER_URL`, run the `km_users` line and recreate the webservice. Do this only for the same provider: another provider's user ids belong to other people.

## Map loads but no GPS tracks appear

**Possible causes:**

1. **`km_pruned` is empty**: the loader and pruner services fill it continuously;
   on a fresh install they first have to work through the position backlog. Check
   their progress:
   ```bash
   docker compose logs --tail 20 kalamaps_loader kalamaps_pruner
   ```

2. **Time window**: the default time window is the last year. If all data is older, extend the range in the date panel.

3. **Device authorisation**: verify the logged-in user has a grant for the device (`km_device_access`).

## PostGIS init errors / missing tables

Reset the database (destroys all data):

```bash
docker compose down && sudo rm -rf postgis/data && docker compose up -d
```

This destroys `kalamaps_db`, including `km_positions` and `km_pruned`, whose history beyond Traccar's own retention cannot be refetched. Take a [backup](backups.md) first; it keeps both.

## Connection refused from webservice to PostGIS or Traccar

Check that service names in `.env` match the container names in `docker-compose.yml`:

- PostGIS: `POSTGRES_HOST=kalamaps_postgis`
- Traccar internal: `traccar_server` (for OIDC token/userinfo URLs)

## H3 stats not showing / reachability returns empty

The fuposta service's ingestor may not have processed data yet. Check its logs:

```bash
docker compose logs kalamaps_fuposta
```

H3 stats are built from `km_pruned`: if the loader/pruner haven't filled it yet, or the ingestor hasn't run, stats will be empty. The ingestor runs continuously; on first run it processes the full backlog before stats appear; check its logs for progress.

## A changed `.env` has no effect

`docker compose restart` keeps the old environment. Recreate the containers:

```bash
docker compose up -d
```

A change to the source needs a new image: `docker compose up -d --build`.

## No live positions behind a proxy

See [HTTPS / Reverse Proxy](deployment.md#https--reverse-proxy).
