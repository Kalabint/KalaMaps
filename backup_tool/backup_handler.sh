#!/bin/bash
# Host wrapper for the kalamaps DB backup. Sources ./backup.env, copies the
# in-container script (+ backup.env, + gpg pubkey when ENCRYPT=true) into the
# postgis container, runs it, then optionally rsyncs the result off-box.
#
#   ./backup_handler.sh               -> create a backup
#   ./backup_handler.sh <file>        -> restore <file> from the backup dir beside the live database
#   ./backup_handler.sh --switch      -> use the restored database
#   ./backup_handler.sh --switch-back -> undo the switch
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

MODE=${1:-}
case "$MODE" in
    --switch|--switch-back) ;;
    -*) echo "usage: $0 [<backup file> | --switch | --switch-back]" >&2; exit 2 ;;
esac

# Runs the in-container script with the given arguments (no shell in between, so
# a file name is taken as it is).
in_container() {
    docker exec -e BACKUP_UID="$(id -u)" -e BACKUP_GID="$(id -g)" \
        "${CONTAINER_NAME}" bash /tmp/backup_script.sh "$@"
}

# --- Push config + script (and pubkey when encrypting) into the container ---
log "Staging into ${CONTAINER_NAME} ..."
docker cp ./backup.env       "${CONTAINER_NAME}:/tmp/backup.env"       || { log "cp backup.env failed"; exit 1; }
docker cp ./backup_script.sh "${CONTAINER_NAME}:/tmp/backup_script.sh" || { log "cp backup_script.sh failed"; exit 1; }
if [ "$ENCRYPT" = "true" ]; then
    docker cp "${GPG_PUBKEY_FILE:-kalamaps-db-backup.pub.asc}" \
        "${CONTAINER_NAME}:/tmp/kalamaps-db-backup.pub.asc" || { log "cp pubkey failed"; exit 1; }
fi

# --- Restore beside the live database: everything keeps running ---
if [ -n "$MODE" ] && [ "${MODE#-}" = "$MODE" ]; then
    in_container "$MODE" 2>&1 | tee -a "$LOG_FILE"
    [ "${PIPESTATUS[0]}" -eq 0 ] || { log "Restore FAILED."; exit 1; }
    exit 0
fi

# --- Switch: the only step that needs the services stopped ---
start_services() {
    [ -n "$RESTORE_STOP_SERVICES" ] || return 0
    log "Starting ${RESTORE_STOP_SERVICES} ..."
    docker compose -f "$COMPOSE_FILE_PATH" start $RESTORE_STOP_SERVICES \
        || log "compose start failed: start the services manually"
}
if [ -n "$MODE" ]; then
    # Refuse before anything is stopped.
    in_container "--can-${MODE#--}" 2>&1 | tee -a "$LOG_FILE"
    [ "${PIPESTATUS[0]}" -eq 0 ] || exit 1
    # Also after an interrupt or a failed stop, which may have stopped some.
    trap start_services EXIT
    if [ -n "$RESTORE_STOP_SERVICES" ]; then
        log "Stopping ${RESTORE_STOP_SERVICES} ..."
        docker compose -f "$COMPOSE_FILE_PATH" stop $RESTORE_STOP_SERVICES \
            || { log "compose stop failed, nothing renamed"; exit 1; }
    fi
    in_container "$MODE" 2>&1 | tee -a "$LOG_FILE"
    [ "${PIPESTATUS[0]}" -eq 0 ] || exit 1
    exit 0
fi

# --- Back up (pass the host uid/gid so the result is chowned back to us) ---
log "Running backup script in container ..."
OUTPUT=$(in_container 2>&1)
rc=$?
printf '%s\n' "$OUTPUT" >> "$LOG_FILE"
if [ $rc -ne 0 ]; then log "FAILED: $OUTPUT"; exit 1; fi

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
    log "REMOTE_ENABLED=false: local-only."
fi

log "Done: ${HOST_FILE}"
exit 0
