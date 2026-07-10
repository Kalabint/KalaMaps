#!/bin/bash
# Runs INSIDE the postgis container (copied to /tmp by backup_handler.sh, which
# also copies backup.env there). Config from backup.env; the DB password comes
# from the container's own POSTGRES_PASSWORD — no secret is stored in the env.
#
#   backup_script.sh                -> create a backup
#   backup_script.sh <file>         -> restore <file> from /backup
set -o pipefail

ENV_FILE=/tmp/backup.env
[ -f "$ENV_FILE" ] && . "$ENV_FILE"

: "${DB_HOST:=localhost}"
: "${DB_USER:=kalamaps_user}"
: "${DB_NAME:=kalamaps_db}"
: "${ENCRYPT:=false}"
: "${GPG_RECIPIENT:=kalamaps-db-backup}"
: "${GPG_PUBKEY_FILE:=/tmp/kalamaps-db-backup.pub.asc}"
: "${EXCLUDE_PATTERN:=}"
: "${BACKUP_UID:=}"   # host uid/gid to chown the result to (passed via docker exec -e)
: "${BACKUP_GID:=}"

BACKUP_DIR=/backup    # the bind-mount target inside the container (host ./backup)
LOG_FILE=${BACKUP_DIR}/backup.log
log() { echo "$(date +'%Y-%m-%d %H:%M:%S'): $1" | tee -a "$LOG_FILE"; }

export PGPASSWORD=${POSTGRES_PASSWORD}

# Compressor: prefer pigz (parallel), fall back to gzip (always present). A
# .sql.gz written by either is readable by either, so restore is agnostic.
if command -v pigz >/dev/null 2>&1; then CZ=pigz; DZ="pigz -dc"; TZ="pigz -t"
else CZ=gzip; DZ="gzip -dc"; TZ="gzip -t"; fi

# --- Restore mode: a filename argument switches to restore ---
if [ -n "$1" ]; then
    RESTORE_FILE=${BACKUP_DIR}/$1
    [ -f "$RESTORE_FILE" ] || { log "Restore file not found: $RESTORE_FILE"; exit 1; }
    log "Restoring $DB_NAME from $RESTORE_FILE ..."
    case "$RESTORE_FILE" in
        *.gpg) STREAM="gpg --batch --decrypt \"$RESTORE_FILE\"" ;;
        *)     STREAM="cat \"$RESTORE_FILE\"" ;;
    esac
    if eval "$STREAM | $DZ | pg_restore --clean --if-exists -h \"$DB_HOST\" -U \"$DB_USER\" -d \"$DB_NAME\""; then
        log "Restore OK"
    else
        log "Restore FAILED"; exit 1
    fi
    # Post-restore reconciliation. The dump keeps system_cursors data but not the
    # km_h3_* data those cursors describe, so restored h3 cursors point past empty
    # aggregates — the ingestor would resume from them and silently never
    # re-aggregate the past. Empty tables + no h3 cursors = the live loop
    # re-ingests everything from km_pruned (same end state as a fuposta.rebuild,
    # ingestor.py run_rebuild). A km_jobs row restored as 'running' would wedge
    # the rebuild queue forever (enqueue dedups on queued|running, claim only
    # takes queued) — mark it failed.
    if psql -h "$DB_HOST" -U "$DB_USER" -d "$DB_NAME" -v ON_ERROR_STOP=1 \
        -c "DELETE FROM system_cursors WHERE worker_name='h3'" \
        -c "UPDATE km_jobs SET status='failed', finished_at=now() WHERE status='running'"; then
        log "Post-restore reconciliation OK (h3 cursors cleared, stale running jobs failed)"; exit 0
    else
        log "Restore OK but reconciliation FAILED — run the two statements above manually before starting the workers"; exit 1
    fi
fi

# --- Backup mode ---
# Resolve the exclude pattern to concrete table names (case-insensitive ILIKE),
# so new or differently-cased re-derivable tables are caught automatically —
# not a brittle hardcoded list that silently misses one.
EXCLUDE_FLAGS=""
if [ -n "$EXCLUDE_PATTERN" ]; then
    # Abort if the resolver query fails: an empty $( ) would silently drop every
    # exclusion and dump the full derived layer with exit 0.
    EXCLUDED_TABLES=$(psql -h "$DB_HOST" -U "$DB_USER" -d "$DB_NAME" -tAc \
        "SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename ILIKE '$EXCLUDE_PATTERN'") \
        || { log "Exclude resolution FAILED — refusing to dump with no exclusions"; exit 1; }
    for t in $EXCLUDED_TABLES; do
        EXCLUDE_FLAGS="${EXCLUDE_FLAGS} --exclude-table-data=${t}"
    done
    log "Excluding table data: $(echo $EXCLUDED_TABLES | tr '\n' ' ')"
fi

# -Z0: skip pg_dump's single-threaded zlib and let pigz compress in parallel.
if [ "$ENCRYPT" = "true" ]; then
    command -v gpg >/dev/null || { apt-get update && apt-get install -y gnupg; }
    [ -f "$GPG_PUBKEY_FILE" ] || { log "ENCRYPT=true but pubkey $GPG_PUBKEY_FILE missing; refusing to write unencrypted"; exit 1; }
    gpg --batch --import "$GPG_PUBKEY_FILE" 2>/dev/null
    OUT=${BACKUP_DIR}/${DB_NAME}_$(date +'%Y-%m-%d_%H-%M-%S').sql.gz.gpg
    log "Creating ENCRYPTED backup -> $OUT"
    if ! pg_dump -Fc -Z0 ${EXCLUDE_FLAGS} -h "$DB_HOST" -U "$DB_USER" -d "$DB_NAME" \
            | $CZ \
            | gpg --batch --yes --trust-model always --encrypt --recipient "$GPG_RECIPIENT" -o "$OUT"; then
        log "Backup FAILED (dump|gzip|encrypt)"; rm -f "$OUT"; exit 1
    fi
else
    OUT=${BACKUP_DIR}/${DB_NAME}_$(date +'%Y-%m-%d_%H-%M-%S').sql.gz
    log "Creating UNENCRYPTED backup -> $OUT"
    if ! pg_dump -Fc -Z0 ${EXCLUDE_FLAGS} -h "$DB_HOST" -U "$DB_USER" -d "$DB_NAME" | $CZ > "$OUT"; then
        log "Backup FAILED (dump|gzip)"; rm -f "$OUT"; exit 1
    fi
fi

[ -s "$OUT" ] || { log "Backup empty/missing: $OUT"; exit 1; }
if [ "$ENCRYPT" != "true" ]; then
    $TZ "$OUT" || { log "gzip verify FAILED: $OUT"; exit 1; }
fi

# An unencrypted dump carries km_users hashes / km_connections tokens — keep it
# private (600, was 777) and hand ownership to the invoking host user so the
# handler (and rsync) can use it.
chmod 600 "$OUT"
[ -n "$BACKUP_UID" ] && chown "${BACKUP_UID}:${BACKUP_GID:-$BACKUP_UID}" "$OUT" 2>/dev/null
:

log "Backup OK: $OUT ($(du -h "$OUT" | cut -f1))"
echo "BACKUP_PATH=${OUT}"
