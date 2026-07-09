---
title: Backups
nav_order: 10
---

# Backups

Two scripts handle backup and restore:

- `backup_script.sh` runs **inside** the PostGIS container — the actual `pg_dump` / `pg_restore`.
- `backup_handler.sh` is the **host** wrapper: it copies the script into the container, runs it, and rsyncs the result out.

## What gets backed up

`backup_script.sh` runs `pg_dump -Fc` (custom format) on `kalamaps_db` with `--exclude-table-data` for the regenerable data (schemas stay in the dump, so a restore boots clean):

- `km_positions` — disposable raw buffer, refetched from Traccar by the loader
- `km_h3_agg`, `km_h3_agg_all`, `km_h3_agg_by_dir`, `km_h3_stats` — rebuilt from `km_pruned` by the ingestor
- `system_cursors` — the h3 ingest cursors, which must reset together with the `km_h3_*` tables

`km_pruned` — the keep-everything archive, not refetchable once Traccar's own retention has passed — and all control-plane/state tables **are** backed up. The dump is compressed with `pigz` and verified with `pigz -t`.

## Create a backup

```bash
bash backup_handler.sh
```

Writes `/backup/kalamaps_db_<timestamp>.sql.gz` (the host `./backup` dir is mounted into the container).

## Restore

Pass a backup filename — `backup_script.sh` switches to restore mode (`pg_restore --clean --if-exists`):

```bash
bash backup_handler.sh kalamaps_db_2026-06-09_03-00-00.sql.gz
```

## Parameters

| Variable | Script | Default | Purpose |
|----------|--------|---------|---------|
| `POSTGRES_USER` / `POSTGRES_PASSWORD` | container | from `.env` | DB credentials |
| `DB_NAME` | both | `kalamaps_db` | database to dump/restore |
| `BACKUP_DIR` | container | `/backup` (← host `./backup`) | dump location |
| first argument (`$1`) | both | — | omitted = backup; a filename = restore it |

## Automating

Schedule `backup_handler.sh` from host cron.

Note: `backup_handler.sh` defines `REMOTE_USER` / `REMOTE_HOST` / `REMOTE_DIR`, but its rsync step currently writes to a local directory — those remote variables are unused. Point the rsync target at them for off-host backups.
