#!/bin/bash
# Role-level GUC defaults for the app role. Runs once on a fresh volume
# (docker-entrypoint-initdb.d), AFTER the postgres entrypoint has created
# $POSTGRES_USER. ALTER ROLE ... SET persists in pg_db_role_setting, so every
# connection inherits it with no per-query SET LOCAL.
set -e

# work_mem: the MVT snap-to-grid dedup sort spills to disk at the stock 4 MB on
# dense tiles. Worst case is the densest z14 tile over all history (~248k rows
# -> ~42 MB sort); 128 MB keeps it in RAM with ~3x headroom. RAM stays bounded
# by the webservice pool cap (30 conns), not max_connections. Equivalent to
# `ALTER ROLE kalamaps_user SET work_mem='128MB'`.
# See docs/design/contracts.md.
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<-EOSQL
	ALTER ROLE "$POSTGRES_USER" SET work_mem = '128MB';
EOSQL
