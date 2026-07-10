#!/bin/bash
# Host wrapper for the kalamaps DB backup. Sources ./backup.env, copies the
# in-container script (+ backup.env, + gpg pubkey when ENCRYPT=true) into the
# postgis container, runs it, then optionally rsyncs the result off-box.
#
#   ./backup_handler.sh             -> create a backup
#   ./backup_handler.sh <file>      -> restore <file> from the backup dir
cd "$(dirname "$0")" || exit 1
[ -f ./backup.env ] || { echo "backup.env not found next to this script"; exit 1; }
. ./backup.env

: "${CONTAINER_NAME:?set CONTAINER_NAME in backup.env}"
: "${HOST_BACKUP_DIR:=./backup}"
: "${ENCRYPT:=false}"
: "${REMOTE_ENABLED:=false}"
: "${RESTORE_STOP_SERVICES:=}"
COMPOSE_FILE_PATH=../docker-compose.yml

LOG_FILE=./backup_handler.log
touch "$LOG_FILE"
log() { echo "$(date +'%Y-%m-%d %H:%M:%S'): $1" | tee -a "$LOG_FILE"; }

# --- Push config + script (and pubkey when encrypting) into the container ---
log "Staging into ${CONTAINER_NAME} ..."
docker cp ./backup.env       "${CONTAINER_NAME}:/tmp/backup.env"       || { log "cp backup.env failed"; exit 1; }
docker cp ./backup_script.sh "${CONTAINER_NAME}:/tmp/backup_script.sh" || { log "cp backup_script.sh failed"; exit 1; }
if [ "$ENCRYPT" = "true" ]; then
    docker cp "${GPG_PUBKEY_FILE:-kalamaps-db-backup.pub.asc}" \
        "${CONTAINER_NAME}:/tmp/kalamaps-db-backup.pub.asc" || { log "cp pubkey failed"; exit 1; }
fi

# Restore needs the DB to itself: pg_restore --clean DROPs tables that the
# workers hold connections/locks on. Stop them for the duration, restart after
# (even on failure — a half-restored DB with dead workers is harder to debug).
if [ -n "$1" ] && [ -n "$RESTORE_STOP_SERVICES" ]; then
    log "Restore mode: stopping ${RESTORE_STOP_SERVICES} ..."
    docker compose -f "$COMPOSE_FILE_PATH" stop $RESTORE_STOP_SERVICES \
        || { log "compose stop failed"; exit 1; }
fi

# --- Run it (pass the host uid/gid so the result is chowned back to us) ---
log "Running backup script in container ..."
OUTPUT=$(docker exec -e BACKUP_UID="$(id -u)" -e BACKUP_GID="$(id -g)" \
    "${CONTAINER_NAME}" sh -c "chmod +x /tmp/backup_script.sh && /tmp/backup_script.sh $1" 2>&1)
rc=$?
printf '%s\n' "$OUTPUT" >> "$LOG_FILE"

if [ -n "$1" ] && [ -n "$RESTORE_STOP_SERVICES" ]; then
    log "Restarting ${RESTORE_STOP_SERVICES} ..."
    docker compose -f "$COMPOSE_FILE_PATH" start $RESTORE_STOP_SERVICES \
        || log "compose start failed — start the services manually"
fi

if [ $rc -ne 0 ]; then log "FAILED: $OUTPUT"; exit 1; fi

# Restore mode (arg given) needs no off-box copy.
[ -n "$1" ] && { log "Restore complete."; exit 0; }

# --- Resolve the produced file (in-container /backup -> host HOST_BACKUP_DIR) ---
CONT_PATH=$(printf '%s\n' "$OUTPUT" | grep -oP '^BACKUP_PATH=\K/backup/\S+')
[ -n "$CONT_PATH" ] || { log "Could not determine backup file from script output"; exit 1; }
HOST_FILE="${HOST_BACKUP_DIR}/$(basename "$CONT_PATH")"
log "Backup file: ${HOST_FILE} ($(du -h "$HOST_FILE" 2>/dev/null | cut -f1))"

# --- Optional off-box copy ---
if [ "$REMOTE_ENABLED" = "true" ]; then
    : "${REMOTE_USER:?}"; : "${REMOTE_HOST:?}"; : "${REMOTE_DIR:?}"; : "${SSH_KEY:=$HOME/.ssh/id_rsa}"
    log "rsync -> ${REMOTE_USER}@${REMOTE_HOST}:${REMOTE_DIR}"
    if ! rsync -avh --progress --mkpath \
            -e "ssh -i ${SSH_KEY} -o BatchMode=yes -o ConnectTimeout=15" \
            "$HOST_FILE" "${REMOTE_USER}@${REMOTE_HOST}:${REMOTE_DIR}/"; then
        log "rsync to ${REMOTE_HOST} FAILED"; exit 1
    fi
else
    log "REMOTE_ENABLED=false — local-only."
fi

log "Done: ${HOST_FILE}"
exit 0
