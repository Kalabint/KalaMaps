---
title: Backups
nav_order: 10
---

# Backups

The tooling lives in `backup_tool/`:

- `backup_tool/backup.env`: all configuration, no secrets (the DB password is inherited from the container's own `POSTGRES_PASSWORD` at runtime).
- `backup_tool/backup_script.sh` runs **inside** the PostGIS container: the actual `pg_dump` / `pg_restore`.
- `backup_tool/backup_handler.sh` is the **host** wrapper: it copies the env + script into the container, runs it, and optionally rsyncs the result off-box.

Check `CONTAINER_NAME` before the first run: it is the name `docker compose ps` shows, which follows the checkout's directory or `-p`. `--switch` and `--switch-back` stop and start services under the directory's default project; under `-p`, empty `RESTORE_STOP_SERVICES` and stop them yourself.

## What gets backed up

`pg_dump -Fc` (custom format, `-Z0` piped through pigz/gzip) on `kalamaps_db`. Table **data** matching `EXCLUDE_PATTERN` (`km_h3%`, resolved case-insensitively against `pg_tables` at backup time) is excluded; the schemas stay in the dump so a restore boots clean.

- **Excluded data (derived)**: the `km_h3*` statistics and the ingestor's queue tables: rebuilt from `km_pruned` by the fuposta ingestor.
- **Kept (core)**: `km_positions` (the raw positions; for phones, imported files and what Traccar no longer holds there is no other source) and `km_pruned` (the keep-everything LOD archive), the loader/pruner cursor state, and every config/auth table.

Import files (`km_file_import.file`) are in the dump. They are stored gzipped and do not shrink again: each adds about 1.15 times its stored size to a backup (hex text, then gzip, measured on a GPX and a CSV export).

The dump is gzip-verified (unencrypted only), chmod 600 (it carries password hashes and service tokens), and chowned back to the invoking host user.

## Create a backup

```bash
backup_tool/backup_handler.sh
```

Writes `backup/kalamaps_db_<timestamp>.sql.gz` (`.sql.gz.gpg` with `ENCRYPT=true`; the host `./backup` dir is mounted into the container at `/backup`). If the exclude-pattern resolution fails, the backup aborts rather than silently dumping everything.

An encrypted file is decrypted inside the container: a restore needs the private key in that container's gpg keyring, and the handler copies only the public one.

## Restore

A restore goes into a second database, `<DB_NAME>_restore`, while everything keeps running. The live one changes only when you switch.

```bash
backup_tool/backup_handler.sh kalamaps_db_<timestamp>.sql.gz   # restore beside and check
backup_tool/backup_handler.sh --switch                          # use it
backup_tool/backup_handler.sh --switch-back                     # undo
```

**Restore.** The file is read once to its end, then restored with `pg_restore --exit-on-error`. Owner, locale, rights and `ALTER DATABASE ... SET` settings are copied from the live database. Checked before it counts: every table has the rows the file holds, all indexes are valid, an enabled administrator exists. A table of users, devices, first and last position and size, restored beside live, shows whether it is the right file. On a failure the half-made database is removed and the live one is as it was. A `<DB_NAME>_restore` that this tool did not make is never replaced.

The h3 cursors are cleared (the dump has no `km_h3_*` data; fuposta re-aggregates from `km_pruned`) and jobs restored as `running` are marked `failed`.

**Room.** The data volume needs the live database's size plus `RESTORE_SPARE_MB` free, or the restore does not start. After a switch both databases exist until you delete the old one, and the h3 statistics are built again.

**Switch.** Stops `RESTORE_STOP_SERVICES`, renames the live database to `<DB_NAME>_before_<time>` and the checked one to `<DB_NAME>`, starts the services. Both renames happen or neither: any other open connection (a `psql`, a database browser) refuses it. It prints the command that deletes the old database; nothing deletes it for you.

**What the restored database does not have** is everything after the backup: it stays in `<DB_NAME>_before_<time>`.

- Traccar positions come again by themselves: the loader continues from the restored cursor, as far back as Traccar still has them.
- Phones that send straight to KalaMaps do not send an accepted position again, so those are in the old database only. What they could not deliver while the services were stopped they keep and send later, with offline buffering on in the app.
- Imports, users, settings, shares and devices added since the backup have to be made again.

**Switch back** renames the old database back and the restored one to `<DB_NAME>_undone_<time>`, which keeps what arrived while it was live.

## Parameters

All in `backup_tool/backup.env`:

| Variable | Default | Purpose |
|----------|---------|---------|
| `CONTAINER_NAME` | `kalamaps-kalamaps_postgis-1` | target container |
| `DB_USER` / `DB_NAME` | `kalamaps_user` / `kalamaps_db` | database to dump/restore |
| `HOST_BACKUP_DIR` | `../backup` | host side of the `/backup` mount |
| `EXCLUDE_PATTERN` | `km_h3%` | ILIKE pattern for excluded table data; empty = dump everything |
| `RESTORE_STOP_SERVICES` | `kalamaps_loader kalamaps_pruner kalamaps_fuposta kalamaps_webservice` | compose services stopped around `--switch` / `--switch-back` |
| `RESTORE_SPARE_MB` | `1024` | free space a restore wants on top of the live database's size |
| `ENCRYPT` + `GPG_*` | `false` | stream the dump through gpg to a public key |
| `REMOTE_ENABLED` + `REMOTE_*`, `SSH_KEY` | `false` | rsync the finished file off-box |

## Automating

Schedule `backup_tool/backup_handler.sh` from host cron.