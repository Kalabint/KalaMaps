---
title: Backups
nav_order: 10
---

# Backups

Two scripts handle backup and restore:

- `backup_script.sh` runs **inside** the PostGIS container — the actual `pg_dump` / `pg_restore`.
- `backup_handler.sh` is the **host** wrapper: it copies the script into the container, runs it, and rsyncs the result out.

## What gets backed up

`backup_script.sh` runs `pg_dump -Fc` (custom format) and **excludes every `kalaMaps*` table** (one `-T` per table). The pruned tiers and H3 statistics are re-derivable from `tc_positions`, so the backup carries only Traccar's core data — smaller, and the KalaMaps tables rebuild from the pruner/ingestor after a restore. The dump is compressed with `pigz` and verified with `pigz -t`.

## Create a backup

```bash
bash backup_handler.sh
```

Writes `/backup/traccar_db_<timestamp>.sql.gz` (the host `./backup` dir is mounted into the container).

## Restore

Pass a backup filename — `backup_script.sh` switches to restore mode (`pg_restore --clean --if-exists`):

```bash
bash backup_handler.sh traccar_db_2026-06-09_03-00-00.sql.gz
```

## Parameters

| Variable | Script | Default | Purpose |
|----------|--------|---------|---------|
| `POSTGRES_USER` / `POSTGRES_PASSWORD` | container | from `.env` | DB credentials |
| `DB_NAME` | both | `traccar_db` | database to dump/restore |
| `BACKUP_DIR` | container | `/backup` (← host `./backup`) | dump location |
| first argument (`$1`) | both | — | omitted = backup; a filename = restore it |

## Automating

Schedule `backup_handler.sh` from host cron.

Note: `backup_handler.sh` defines `REMOTE_USER` / `REMOTE_HOST` / `REMOTE_DIR`, but its rsync step currently writes to a local directory — those remote variables are unused. Point the rsync target at them for off-host backups.
