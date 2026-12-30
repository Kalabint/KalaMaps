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

`NODE_ENV` does not decide cookie flags. The session, OIDC state and OIDC redirect cookies are marked `Secure` per request: only when the peer is in `KM_TRUSTED_PROXIES` and sends `X-Forwarded-Proto: https` (see [Request identity behind a proxy](#request-identity-behind-a-proxy)). Direct LAN requests over plain http get non-`Secure` cookies, so both access paths work at once, whatever `NODE_ENV` is. A proxied deployment that leaves `KM_TRUSTED_PROXIES` empty still logs in, but its cookies are not `Secure`.

## Ports

| Service               | External Port  | Internal Port |
| --------------------- | -------------- | ------------- |
| `kalamaps_webservice` | 27155          | 3000          |
| `kalamaps_postgis`    | 127.0.0.1:5446 | 5432          |

PostGIS is published on the loopback interface only; the other services reach it as `kalamaps_postgis:5432` on the compose network.

The Python services (`kalamaps_loader`, `kalamaps_pruner`, `kalamaps_fuposta`) publish no host ports; their APIs are reached only through the webservice proxy, and the loader/pruner health endpoints (`:5003` / `:5002`) serve the compose healthchecks in-container.

`kalamaps_fuposta` checks `GET :5000/api/health` the same way: 200 `{"status":"ok","ingestor_age_s":n}`, else 503 with `stale` (ingestor's `km_workers` row older than 1800 s, or absent) or `db_error` (3 s statement timeout). 1800 s is twice the ingestor's own 900 s chunk-stall limit, because its beat only pauses while it waits for in-flight chunks; an idle ingestor still beats every 5 s. `FUPOSTA_HEALTH_STALE_S` overrides. `start_period` is 120 s: a fresh volume reaches the first beat once the pruner has created `km_pruned`. A restored dump with diverged pre-rolls can take longer and shows unhealthy until the first beat; Docker does not restart on unhealthy.

Every service logs through one `x-logging` anchor in `docker-compose.yml`: json-file, `max-size` 400m x `max-file` 5, so at most 2 GB per container. Docker's default is unbounded, and a per-row warning can fill the host disk. Normal days log under 0.5 MB per service, but such a flood writes about 1 GB a day; 100 MB would keep only its last 2-3 hours, 2 GB keeps about two days of it. The cap applies only to containers created after the change (`docker compose up -d` recreates them). Recreating a container deletes its old log, so save it first if it matters: `docker logs --timestamps <container> > file 2>&1`.

Gotcha: fuposta's `:5000` has no authentication (it holds no token and checks nothing). Anything that can reach it, every container on `kalamaps_network` included, bypasses the webservice's session and grant checks.

Traccar runs as a separate stack (its own compose); KalaMaps connects to it over the
network via the connections registered in `km_connections`.

## What leaves your network

The app calls two outside hosts. The browser calls them, not the server, and both addresses are fixed in the code: no setting points them elsewhere or switches them off.

| Host                                           | Called                                                                                                                  | What it gets                                                                                                                                               |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tiles.openfreemap.org` (base map)             | Whenever a map is shown, share pages included; for pictures and videos with a map; for place names and name suggestions | The tiles asked for, which is the area looked at: mostly where your devices are. Name lookups ask for the tiles around a place or the two ends of a drive. |
| `nominatim.openstreetmap.org` (address search) | When someone presses Enter or the magnifier in the map's search box, with 3 characters or more; never while typing      | The text searched for. Its use is subject to the [Nominatim usage policy](https://operations.osmfoundation.org/policies/nominatim/).                       |

Both also see the browser's IP address and the origin of the page (scheme, host name, port), for the viewers of a share link too. Neither is sent positions, device names or share tokens: the webservice answers with `Referrer-Policy: strict-origin-when-cross-origin`, so the path and query of a page stay behind. The search text is sent as written, apart from case and spacing.

The addresses are `MAP_STYLE_URL` in `kalaMaps_webservice/src/lib/publicConfig.ts` and `NOMINATIM_SEARCH` in `kalaMaps_webservice/src/lib/utils/addressSearch.ts`; using others, such as servers of your own, means changing them there and rebuilding.

Other outside traffic goes to addresses you set: the browser asks the OSRM server of `PUBLIC_OSRM_BASE_URL`, when set, for routes between the points concerned; the server talks to your Traccar connections and OIDC issuer.

Building the images downloads from Docker Hub, the Debian and PostgreSQL package servers, GitHub (the `tdigest` source), PyPI, the npm registry and the Alpine package servers.

## HTTPS / Reverse Proxy

KalaMaps does not include a reverse proxy. Put your own (Traefik, nginx, Caddy) in front for HTTPS termination, pointing it at host port `27155` (container port `3000`).

The proxy must pass `/ws/traccar` on as a WebSocket. The socket compares the browser's `Origin` with the addressed host, as pages do: either the proxy leaves `Host` unchanged, or it is listed in `KM_TRUSTED_PROXIES` and sends `X-Forwarded-Host` ([below](#request-identity-behind-a-proxy)). Otherwise the map has no live positions.

### Origin

Absolute URLs the server generates come from the
request origin. `adapter-node` builds that from the `Host` header and assumes
`https` unless `PROTOCOL_HEADER` says otherwise, so a proxy that forwards `Host`
unchanged needs no configuration for HTTPS.

Where that assumption does not hold and every request arrives the same way, set one of these. With direct plain http beside a proxy, leave `ORIGIN` and `PROTOCOL_HEADER` unset ([below](#request-identity-behind-a-proxy)).

| Case                                             | Setting                                                      |
| ------------------------------------------------ | ------------------------------------------------------------ |
| Proxy rewrites `Host` to the internal name       | `HOST_HEADER=x-forwarded-host`                               |
| Serving over plain HTTP                          | `PROTOCOL_HEADER=x-forwarded-proto`, or `ORIGIN=http://host` |
| You want the origin pinned regardless of headers | `ORIGIN=https://maps.example.org`                            |

Share links made in the browser need none of this: the server answers a path and
the browser adds the address it uses. A link a phone mints through
`/api/share-tokens` takes the request origin. `PUBLIC_SHARE_BASE` fixes the host
of every share link, for the case where it must differ from the one that minted
it. It does not affect anything else the server emits.

### Host names and referrer policy

- Use different host names for the plain-http and the https paths (for example the
  bare LAN IP and the proxy's domain). Cookies are `Secure` only on https. A browser
  that holds a `Secure` `km_session` for a host refuses the non-`Secure` one that an
  http login on the same host sets, so on one shared name the http login bounces back
  to the login page until the cookie expires or is cleared over https.
- The proxy must not send `Referrer-Policy: no-referrer`. A plain (non-JavaScript)
  form post then carries `Origin: null`, which the CSRF guard refuses with 403;
  enhanced forms and fetches are unaffected. Leave the app's
  `strict-origin-when-cross-origin` as it is: a looser policy hands outside hosts
  [page addresses](#what-leaves-your-network) with coordinates and share tokens.
- Share tokens are bearer secrets carried in URLs. A proxy or CDN access log records
  them in the path of `/tripshare/<token>` (also `/track` and `/__data.json`) and of
  `/api/share-tokens/<token>`, in the `/ws/traccar?token=` query, and in the `Referer`
  of every request the share page makes. Mask or drop those fields. Point share links
  at the https host with `PUBLIC_SHARE_BASE`, not at the plain-http port. The app's own
  logs mask the token in the paths it logs.

### Request identity behind a proxy

The same image answers direct LAN requests over plain http and proxied requests over
https, so no fixed `ORIGIN`, `PROTOCOL_HEADER` or `ADDRESS_HEADER` can serve both (the
last one also throws when the header is absent). Leave all three unset. The app reads
the forwarded headers itself, and only from a peer listed in `KM_TRUSTED_PROXIES`.

| Variable             | Effect                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `KM_TRUSTED_PROXIES` | Comma list of IPs/CIDRs of your reverse proxy (e.g. `192.0.2.5`). Default empty: nothing is trusted. List the proxy's own address, not a Docker bridge range: the range holds its gateway `x.x.0.1`, which is the source of every connection docker-proxy relays to the published port (IPv6 clients, clients on the Docker host), and those could then forge the forwarded headers. A malformed entry is skipped with a logged warning, never widened. A request from a listed peer is taken to be https when `X-Forwarded-Proto` says so (without that header, or from an unlisted peer, a TLS socket from `USE_HTTPS=true` counts), has its client address from the right-most `X-Forwarded-For` entry that is not itself listed, and its host from `X-Forwarded-Host`. |

Without it every proxied client shares the proxy's address in login and share-link
limits, and cookies are not marked `Secure`. Direct requests never honour forwarded
headers.

## Backups

`backup_tool/backup_handler.sh` dumps `kalamaps_db` and restores it: [Backups](backups.md).

## Updating

```bash
git pull
docker compose up -d --build
```

This rebuilds every image, Postgres included, and each service brings the database up to its code at start:

An update that replaces indexes of `km_pruned` builds the new ones before it drops the old: it needs free disk for both (the five tile indexes: 3.4 GB at 29 million kept rows), and the pruner's writes wait while they build. The old ones go after that with `DROP INDEX CONCURRENTLY`, beside the running pruner: it waits for long reads without holding anybody up (a plain drop would queue every new read behind the longest one), and one that did not finish is taken up at the next start. A tile reads the index alone only on pages a vacuum has seen, so after the indexes the pruner vacuums `km_pruned` once, and `km_pruned` is set to be autovacuumed after 2 % inserts instead of 20 %.

Each service keeps the steps that convert an older database in one file: `kalaMaps_webservice/src/lib/server/storage/migrations.ts`, `loader/migrations.sql`, `pruner/migrations.sql`, `future_position_stats/migrations.sql`. It runs before that service's schema, which describes only the current shape. A step is deleted once every deployment has started on a build that contains it and no backup older than that build is still to be restored.

- Its tables, columns, indexes and functions. A column is added only when the catalog lacks it (a plain `ADD COLUMN IF NOT EXISTS` takes an `ACCESS EXCLUSIVE` lock even when the column exists, and every reader of the table queues behind it while it waits). In the loader, pruner and fuposta the schema step waits at most 5 s for a lock, rolls back and tries again, so a restart during a long read does not hold up the map.
- The extensions: a rebuilt Postgres image brings new extension files, but the database keeps the version it was created with until `ALTER EXTENSION ... UPDATE`. fuposta updates `h3` and `tdigest`, the loader PostGIS (`postgis_extensions_upgrade()`), each a no-op when current. If the image is too old for the code, fuposta stops with `h3 x in the database, 4.2.3 needed: rebuild the postgis image` instead of a missing-function error.

The image's `tdigest` 2.0.0-dev-packed stores the hexagon statistics in about a third of the space ([why and how](design/h3-light-heavy-mode.md#digest-storage-postgisbuildtdigest-packedpatch)). Nothing is converted at start: old rows stay readable, and each is packed when something is next counted into it, which does not shrink the file. To get the space back at once, rewrite the tables with fuposta stopped. Each statement locks its table until it is done (heatmap and forecasts wait), and needs free disk for the new copy beside the old one:

```sql
ALTER TABLE km_h3_agg
  ALTER t_digest_state TYPE tdigest USING t_digest_state::text::tdigest,
  ALTER a_digest_state TYPE tdigest USING a_digest_state::text::tdigest;
-- the same for km_h3_agg_all, and for km_h3_stats in heavy mode
```

Merges are finer since the same version ([why](design/h3-light-heavy-mode.md#merging-digests)). Tiles and forecasts have that at once; what was stored merged keeps its coarse digests until it is made again. For the heatmap over all hours one statement does it, with fuposta stopped:

```sql
SELECT km_h3_build_prerolls();
```

An image from before that version cannot read packed rows. It does not misread them: every query on the digests stops with `could not access file "tdigest_packed"`, fuposta stops at start, and all other tables work. Put the newer image back; nothing is lost. To stay on the older one, dump the database with the newer image and restore it into the older: a dump carries digests as text, in the plain format.

The webservice adds its own columns at start. `km_share_tokens.server_id` (the connection a share link belongs to) arrives this way; existing links get the connection filled in while exactly one connection is enabled. Otherwise they stay without one, are served only while a single connection is enabled, and Settings → Share links marks them; create such a link again to bind it to its device's server.

The PostGIS init scripts in `docker-entrypoint-initdb.d/` only run on an empty data directory. Only the extension setup (`10-extensions.sql`, `IF NOT EXISTS`-guarded) and the role config (`05-role-config.sh`, work_mem) live there now, the loader, pruner and fuposta ingestor bootstrap their own schemas on every container start, so schema changes need no init-script step.

The PostGIS image builds on `postgis/postgis:17-3.6` (Debian 13). Images built before 2026-12 sat on Debian 11, and a data volume created there needs three statements after the first start on the new image. Take a backup first (see [Backups](backups.md)).

```bash
docker compose up -d --build kalamaps_postgis
docker compose exec kalamaps_postgis psql -U kalamaps_user -d kalamaps_db \
  -c "REINDEX DATABASE kalamaps_db;" \
  -c "ALTER DATABASE kalamaps_db REFRESH COLLATION VERSION;" \
  -c "SELECT postgis_extensions_upgrade();"
```

Until then every connection logs `database "kalamaps_db" has a collation version mismatch` (the C library's sort order changed between the two Debian releases, so text indexes have to be rebuilt), and `postgis_full_version()` reports that the core procs need an upgrade. `postgres`, `template1` and `template_postgis` hold no data and only need the `ALTER DATABASE ... REFRESH COLLATION VERSION` line. To see whether another extension is behind its packaged version:

```sql
SELECT name, installed_version, default_version FROM pg_available_extensions
WHERE installed_version IS DISTINCT FROM default_version;
```

A data volume created by a pre-2026-07 image may still have the `timescaledb` extension in its catalog; the current image ships no timescale `.so`, so that volume will crash-loop at boot (every worker's `CREATE TABLE IF NOT EXISTS` trips timescale's DDL event triggers, and even `DROP EXTENSION timescaledb` needs the event triggers dropped first). Migrate such a volume on the OLD image (`DROP EXTENSION timescaledb CASCADE`, same for `pg_cron`) before switching, or start from a fresh volume + backup restore.

A full wipe is the last resort; the reset command lives in [Troubleshooting](troubleshooting.md#postgis-init-errors--missing-tables). Take a backup first (see [Backups](backups.md)): it keeps `km_positions` and `km_pruned`, whose history beyond Traccar's own retention cannot be refetched.

## Rebuilding swollen indexes

The btree indexes of `km_positions`, `km_pruned` and `km_h3_agg` can hold far more pages than their rows need. On an installation with 134 million raw positions the two large ones took 93 and 90 bytes a row, against 50 and 49 built afresh; the three of `km_h3_agg` 72 to 82, against 32. Measure yours first (bytes and estimated rows). `-f` names the checkout whose database is meant:

```bash
docker compose -f /path/to/kalamaps/docker-compose.yml exec kalamaps_postgis \
  psql -U kalamaps_user -d kalamaps_db -c "
  SELECT i.indexrelid::regclass AS index, pg_relation_size(i.indexrelid) AS bytes, t.reltuples::bigint AS rows
  FROM pg_index i JOIN pg_class t ON t.oid = i.indrelid
  WHERE t.relname IN ('km_positions', 'km_pruned', 'km_h3_agg') ORDER BY 2 DESC"
```

Rebuild them one by one. Reads and writes go on (`CONCURRENTLY`); do not restart or update the stack meanwhile, because a starting service waits for the table lock.

```bash
for i in km_positions_pending_idx km_positions_pkey km_positions_fix_idx \
         km_pruned_pkey km_pruned_fix_idx km_pruned_d7_i \
         km_h3_agg_pkey idx_km_h3_agg_hour_r8 idx_km_h3_agg_hour_r10; do
  docker compose -f /path/to/kalamaps/docker-compose.yml exec kalamaps_postgis \
    psql -U kalamaps_user -d kalamaps_db -c "REINDEX INDEX CONCURRENTLY $i"
done
```

Free disk needed while one builds: about three times its new size (the new copy, sort files, WAL), so some 20 GB for a `km_positions` index at 134 million rows. An interrupted rebuild leaves an invalid index ending in `_ccnew`: drop it and run the line again. Measured on a 927 000 row copy with 2 CPUs and everything cached: about 800 000 rows/s; a table larger than memory reads slower.

## Service Health

```bash
docker compose ps        # All services should show "healthy"
docker compose logs -f kalamaps_webservice
docker compose logs -f kalamaps_fuposta
```
