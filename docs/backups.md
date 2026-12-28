---
title: Backups
nav_order: 10
---

# Backups

The tooling lives in `backup_tool/`:

- `backup_tool/backup.env`: all configuration, no secrets (the DB password is inherited from the container's own `POSTGRES_PASSWORD` at runtime).
- `backup_tool/backup_script.sh` runs **inside** the PostGIS container: the actual `pg_dump` / `pg_restore`.
- `backup_tool/backup_handler.sh` is the **host** wrapper: it copies the env + script into the container, runs it, and optionally rsyncs the result off-box.

Check `CONTAINER_NAME` before the first run: it is the name `docker compose ps` shows, which follows the checkout's directory or `-p`. A restore stops and starts services under the directory's default project; under `-p`, empty `RESTORE_STOP_SERVICES` and stop them yourself.

## What gets backed up

`pg_dump -Fc` (custom format, `-Z0` piped through pigz/gzip) on `kalamaps_db`. Table **data** matching `EXCLUDE_PATTERN` (`km_h3%`, resolved case-insensitively against `pg_tables` at backup time) is excluded; the schemas stay in the dump so a restore boots clean.

- **Excluded data (derived)**: the `km_h3*` statistics and the ingestor's queue tables: rebuilt from `km_pruned` by the fuposta ingestor.
- **Kept (core)**: `km_positions` (the raw archive; Traccar is NOT part of this stack, so there is no re-pull source) and `km_pruned` (the keep-everything LOD archive), the loader/pruner cursor state, and every config/auth table.

Import files (`km_file_import.file`) are in the dump. They are stored gzipped and do not shrink again: each adds about 1.15 times its stored size to a backup (hex text, then gzip, measured on a GPX and a CSV export).

The dump is gzip-verified (unencrypted only), chmod 600 (it carries password hashes and service tokens), and chowned back to the invoking host user.

## Create a backup

```bash
backup_tool/backup_handler.sh
```

Writes `backup/kalamaps_db_<timestamp>.sql.gz` (`.sql.gz.gpg` with `ENCRYPT=true`; the host `./backup` dir is mounted into the container at `/backup`). If the exclude-pattern resolution fails, the backup aborts rather than silently dumping everything.

## Restore

Pass a backup filename; the script switches to restore mode (`pg_restore --clean --if-exists`):

```bash
backup_tool/backup_handler.sh kalamaps_db_<timestamp>.sql.gz
```

The handler stops `RESTORE_STOP_SERVICES` (loader, pruner, fuposta, webservice) for the duration (`pg_restore --clean` cannot DROP tables the workers hold connections on) and restarts them after.

**Restore contract (automated in the script):** the dump keeps `system_cursors` data but not the `km_h3_*` data those cursors describe. After a successful restore the script therefore deletes the `worker_name='h3'` cursor rows (empty aggregates + no cursors = the fuposta loop re-ingests everything from `km_pruned`; same end state as a `fuposta.rebuild` job) and marks any `km_jobs` row restored as `running` as `failed` (a stale running job would block the rebuild queue forever).

## Parameters

All in `backup_tool/backup.env`:

| Variable | Default | Purpose |
|----------|---------|---------|
| `CONTAINER_NAME` | `kalamaps-kalamaps_postgis-1` | target container |
| `DB_USER` / `DB_NAME` | `kalamaps_user` / `kalamaps_db` | database to dump/restore |
| `HOST_BACKUP_DIR` | `../backup` | host side of the `/backup` mount |
| `EXCLUDE_PATTERN` | `km_h3%` | ILIKE pattern for excluded table data; empty = dump everything |
| `RESTORE_STOP_SERVICES` | loader pruner fuposta webservice | compose services stopped around a restore |
| `ENCRYPT` + `GPG_*` | `false` | stream the dump through gpg to a public key |
| `REMOTE_ENABLED` + `REMOTE_*`, `SSH_KEY` | `false` | rsync the finished file off-box |

First argument (`$1`): omitted = backup; a filename = restore it.

## Automating

Schedule `backup_tool/backup_handler.sh` from host cron.