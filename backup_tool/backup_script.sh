#!/bin/bash
# Runs INSIDE the postgis container (copied to /tmp by backup_handler.sh, which
# also copies backup.env there). Config from backup.env; the DB password comes
# from the container's own POSTGRES_PASSWORD — no secret is stored in the env.
#
#   backup_script.sh                -> create a backup
#   backup_script.sh <file>         -> restore <file> into <DB_NAME>_restore, check it
#   backup_script.sh --switch       -> put the checked database in the live one's place
#   backup_script.sh --switch-back  -> undo that
#   backup_script.sh --can-switch, --can-switch-back  -> the same refusals, changing nothing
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
: "${CONTAINER_NAME:=<container>}"
: "${RESTORE_SPARE_MB:=1024}" # free space wanted on top of the live database's size

BACKUP_DIR=/backup    # the bind-mount target inside the container (host ./backup)
LOG_FILE=${BACKUP_DIR}/backup.log
log() { echo "$(date +'%Y-%m-%d %H:%M:%S'): $1" | tee -a "$LOG_FILE"; }

export PGPASSWORD=${POSTGRES_PASSWORD}

# Compressor: prefer pigz (parallel), fall back to gzip (always present). A
# .sql.gz written by either is readable by either, so restore is agnostic.
if command -v pigz >/dev/null 2>&1; then CZ=pigz; DZ="pigz -dc"; TZ="pigz -t"
else CZ=gzip; DZ="gzip -dc"; TZ="gzip -t"; fi

# --- Restore and switch ---
# A restore never writes into the live database: it fills a second one, checks it,
# and only --switch changes which of them carries the name the services use.
NEW_DB=${DB_NAME}_restore
# Database comment: says that this tool made a database, and how far it came.
MARK=kalamaps-restore

fail() { log "$1"; exit 1; }

# SQL from stdin against database $1; further arguments go to psql (-v name=value,
# used as :"name" for identifiers and :'name' for literals).
sql() {
    local db=$1
    shift
    psql -X -qtA -v ON_ERROR_STOP=1 -h "$DB_HOST" -U "$DB_USER" -d "$db" \
        -v live="$DB_NAME" -v new="$NEW_DB" "$@"
}
db_exists() { [ "$(sql postgres -v db="$1" <<<"SELECT 1 FROM pg_database WHERE datname = :'db'")" = 1 ]; }
db_mark() {
    sql postgres -v db="$1" <<<"SELECT shobj_description(oid, 'pg_database') FROM pg_database WHERE datname = :'db'"
}
set_mark() { sql postgres -v db="$1" -v mark="$MARK $2" <<<"COMMENT ON DATABASE :\"db\" IS :'mark'"; }
drop_hint() { printf 'docker exec %q dropdb -U %q %q' "$CONTAINER_NAME" "$DB_USER" "$1"; }
human() { numfmt --to=iec-i --suffix=B "$1"; }

# Unpacks the file into pg_restore, which gets the arguments.
file_data() {
    case "$RESTORE_FILE" in
        *.gpg) gpg --batch --decrypt "$RESTORE_FILE" ;;
        *)     cat "$RESTORE_FILE" ;;
    esac | $DZ | pg_restore "$@"
}

can_switch() {
    db_exists "$NEW_DB" || fail "No $NEW_DB to switch to: restore a backup first."
    case "$(db_mark "$NEW_DB")" in
        "$MARK checked "*) ;;
        *) fail "$NEW_DB is not a checked restore of this tool: restore the backup again." ;;
    esac
}

# Sets PREVIOUS: the database the last --switch replaced, from the live one's comment.
previous_db() {
    local mark
    mark=$(db_mark "$DB_NAME") || fail "Cannot read $DB_NAME."
    case "$mark" in
        "$MARK switched previous="*) PREVIOUS=${mark#"$MARK switched previous="} ;;
        *) fail "$DB_NAME did not come from a --switch: nothing to switch back." ;;
    esac
    db_exists "$PREVIOUS" || fail "The database from before the switch, $PREVIOUS, is gone."
}

# $1 takes the live database's place under a new name, $2 becomes the live one.
# Both renames are one transaction: when one fails, neither happens.
swap() {
    sql postgres -1 -v away="$1" -v in="$2" <<'SQL' ||
ALTER DATABASE :"live" RENAME TO :"away";
ALTER DATABASE :"in" RENAME TO :"live";
SQL
        fail "Rename FAILED: both databases keep their names. Close whatever else is connected to them and try again."
}

# Settings, rights and extensions belong to the database, not to the dump.
copy_database_settings() {
    local statements extensions name version have
    statements=$(sql postgres <<'SQL'
SELECT format('ALTER %s SET %I TO %s;',
              CASE WHEN s.setrole = 0 THEN format('DATABASE %I', :'new')
                   ELSE format('ROLE %I IN DATABASE %I', r.rolname, :'new') END,
              split_part(c, '=', 1),
              -- list settings are stored already quoted, element by element
              CASE WHEN split_part(c, '=', 1) IN ('search_path', 'temp_tablespaces', 'local_preload_libraries',
                                                  'session_preload_libraries', 'shared_preload_libraries')
                   THEN substr(c, strpos(c, '=') + 1)
                   ELSE quote_literal(substr(c, strpos(c, '=') + 1)) END)
  FROM pg_db_role_setting s
  JOIN pg_database d ON d.oid = s.setdatabase AND d.datname = :'live'
  LEFT JOIN pg_roles r ON r.oid = s.setrole
 CROSS JOIN LATERAL unnest(s.setconfig) c;
SELECT format('ALTER DATABASE %I CONNECTION LIMIT %s;', :'new', datconnlimit)
  FROM pg_database WHERE datname = :'live' AND datconnlimit <> -1;
SELECT format('REVOKE ALL ON DATABASE %I FROM PUBLIC;', :'new')
  FROM pg_database WHERE datname = :'live' AND datacl IS NOT NULL;
SELECT format('GRANT %s ON DATABASE %I TO %s%s;', a.privilege_type, :'new',
              CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(a.grantee)) END,
              CASE WHEN a.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
  FROM pg_database d CROSS JOIN LATERAL aclexplode(d.datacl) a WHERE d.datname = :'live';
SQL
    ) || return 1
    sql postgres <<<"$statements" || return 1

    extensions=$(sql "$DB_NAME" -F ' ' <<<"SELECT extname, extversion FROM pg_extension ORDER BY oid") || return 1
    while read -r name version; do
        [ -n "$name" ] || continue
        sql "$NEW_DB" -v name="$name" <<<'SET client_min_messages = warning; CREATE EXTENSION IF NOT EXISTS :"name" CASCADE' || return 1
        have=$(sql "$NEW_DB" -v name="$name" <<<"SELECT extversion FROM pg_extension WHERE extname = :'name'") || return 1
        [ "$have" = "$version" ] && continue
        sql "$NEW_DB" -v name="$name" -v version="$version" 2>/dev/null \
            <<<"ALTER EXTENSION :\"name\" UPDATE TO :'version'" \
            || log "Extension $name: live has $version, the restored database has $have and cannot be taken there."
    done <<<"$extensions"
}

check_restored() {
    local table rows have invalid admins bad=0
    while IFS=$'\t' read -r rows table; do
        # "fewer", not "differs": an extension's own table holds rows the file does not carry
        if ! have=$(sql "$NEW_DB" <<<"SELECT count(*) FROM ONLY $table"); then
            log "Check: table $table cannot be read."
            bad=1
        elif [ "$have" -lt "$rows" ]; then
            log "Check: table $table has $have rows, the file holds $rows."
            bad=1
        fi
    done <"$COUNTS"
    invalid=$(sql "$NEW_DB" <<<"SELECT string_agg(indexrelid::regclass::text, ', ') FROM pg_index WHERE NOT (indisvalid AND indisready)") || return 1
    [ -z "$invalid" ] || { log "Check: invalid indexes: $invalid"; bad=1; }
    admins=$(sql "$NEW_DB" <<<"SELECT count(*) FROM km_users WHERE is_admin AND NOT disabled") || return 1
    [ "$admins" -gt 0 ] || { log "Check: no enabled administrator."; bad=1; }
    return $bad
}

# One value of database $1: "-" where there is none, "?" where it cannot be read.
fact() {
    local value
    value=$(sql "$1" <<<"$2" 2>/dev/null) || value='?'
    echo "${value:--}"
}

compare() {
    local label query
    printf '\n%-16s %-20s %s\n' "" "backup (restored)" "live"
    while IFS='|' read -r label query; do
        printf '%-16s %-20s %s\n' "$label" "$(fact "$NEW_DB" "$query")" "$(fact "$DB_NAME" "$query")"
    done <<'ROWS'
users|SELECT count(*) FROM km_users
devices|SELECT count(*) FROM km_devices
first position|SELECT to_char(least((SELECT min(fixtime) FROM km_positions), (SELECT min(fixtime) FROM km_pruned)), 'YYYY-MM-DD HH24:MI')
last position|SELECT to_char(greatest((SELECT max(fixtime) FROM km_positions), (SELECT max(fixtime) FROM km_pruned)), 'YYYY-MM-DD HH24:MI')
database size|SELECT pg_size_pretty(pg_database_size(current_database()))
ROWS
    printf 'backup file      %s (%s)\n\n' "${RESTORE_FILE##*/}" "$(human "$(stat -c %s "$RESTORE_FILE")")"
}

# Drops the half-made database on every way out but success.
CREATED=
COUNTS=
cleanup() {
    [ -z "$COUNTS" ] || rm -f "$COUNTS"
    [ -n "$CREATED" ] || return 0
    if sql postgres <<<'DROP DATABASE IF EXISTS :"new"'; then
        log "Removed $NEW_DB. The live database $DB_NAME and the services are as they were."
    else
        log "The live database $DB_NAME and the services are as they were. Remove $NEW_DB with: $(drop_hint "$NEW_DB")"
    fi
}

restore() {
    local size free need create
    RESTORE_FILE=${BACKUP_DIR}/$1
    [ -f "$RESTORE_FILE" ] || fail "Restore file not found: $RESTORE_FILE"
    db_exists "$DB_NAME" || fail "No database $DB_NAME to restore beside: create it first (createdb)."
    [[ $RESTORE_SPARE_MB =~ ^[0-9]+$ ]] || fail "RESTORE_SPARE_MB is not a number: $RESTORE_SPARE_MB"
    trap cleanup EXIT

    log "Reading $RESTORE_FILE ..."
    COUNTS=$(mktemp) || fail "No temporary file."
    # One line per table with a data entry: rows in the file, tab, table. COPY puts a row on a line.
    file_data -a -f - | awk '
        table == "" && /^COPY .* FROM stdin;$/ {
            table = $0; sub(/^COPY /, "", table); sub(/ (\(.*\) )?FROM stdin;$/, "", table); n = 0; next
        }
        table != "" && $0 == "\\." { print n "\t" table; table = ""; next }
        table != "" { n++ }
    ' >"$COUNTS" || fail "The file cannot be read to its end: damaged, cut off or not a backup. Nothing was changed."
    [ -s "$COUNTS" ] || fail "The file holds no table data. Nothing was changed."

    if db_exists "$NEW_DB"; then
        case "$(db_mark "$NEW_DB")" in
            "$MARK "*) log "Replacing $NEW_DB of an earlier attempt." ;;
            *) fail "$NEW_DB exists and this tool did not make it: rename or drop it. Nothing was changed." ;;
        esac
        sql postgres <<<'DROP DATABASE :"new"' || fail "$NEW_DB cannot be replaced while in use. Nothing was changed."
    fi

    size=$(sql postgres <<<"SELECT pg_database_size(:'live')") || fail "Cannot read the size of $DB_NAME."
    free=$(df -P -B1 "$(sql postgres <<<'SHOW data_directory')" | awk 'NR == 2 { print $4 }')
    [[ $free =~ ^[0-9]+$ ]] || fail "Cannot read the free space of the data volume."
    need=$((size + RESTORE_SPARE_MB * 1024 * 1024))
    [ "$free" -ge "$need" ] || fail "Too little room: $DB_NAME takes $(human "$size"), with RESTORE_SPARE_MB=$RESTORE_SPARE_MB a restore wants $(human "$need") free, the data volume has $(human "$free"). Free space on that disk (an old ${DB_NAME}_before_* database, images, logs) or enlarge it. Nothing was changed."

    # Owner, encoding and locale as the live database has them.
    create=$(sql postgres <<'SQL'
SELECT format('CREATE DATABASE %I TEMPLATE template0 OWNER %I ENCODING %L LC_COLLATE %L LC_CTYPE %L',
              :'new', pg_get_userbyid(datdba), pg_encoding_to_char(encoding), datcollate, datctype)
       || CASE datlocprovider
              WHEN 'i' THEN format(' LOCALE_PROVIDER icu ICU_LOCALE %L', datlocale)
              WHEN 'b' THEN format(' LOCALE_PROVIDER builtin BUILTIN_LOCALE %L', datlocale)
              ELSE '' END
  FROM pg_database WHERE datname = :'live'
SQL
    ) || fail "Cannot read how $DB_NAME was made."
    sql postgres <<<"$create" || fail "Cannot create $NEW_DB."
    CREATED=1
    set_mark "$NEW_DB" "incomplete" || fail "Cannot mark $NEW_DB."

    log "Restoring into $NEW_DB (the live database stays in use) ..."
    file_data --exit-on-error -h "$DB_HOST" -U "$DB_USER" -d "$NEW_DB" || fail "Restore FAILED."
    copy_database_settings || fail "Copying the database settings FAILED."
    log "Checking $NEW_DB ..."
    check_restored || fail "The restored database did not pass the checks."
    # The dump keeps system_cursors data but not the km_h3_* data those cursors
    # describe, so restored h3 cursors point past empty aggregates and the ingestor
    # would never re-aggregate the past. A km_jobs row restored as 'running' would
    # wedge the rebuild queue (enqueue dedups on queued|running, claim only takes queued).
    sql "$NEW_DB" -1 <<'SQL' || fail "Reconciliation FAILED."
DELETE FROM system_cursors WHERE worker_name = 'h3';
UPDATE km_jobs SET status = 'failed', finished_at = now() WHERE status = 'running';
SQL
    compare
    set_mark "$NEW_DB" "checked ${RESTORE_FILE##*/}" || fail "Cannot mark $NEW_DB."
    CREATED=
    log "$NEW_DB is restored and checked, $DB_NAME is unchanged. To use the restored one: ./backup_handler.sh --switch"
}

if [ -n "${1:-}" ]; then
    exec 9>/tmp/kalamaps-restore.lock
    flock -n 9 || fail "Another restore or switch is running."
    case "$1" in
        --can-switch) can_switch ;;
        --can-switch-back) previous_db ;;
        --switch)
            can_switch
            old=${DB_NAME}_before_$(date +'%Y%m%d_%H%M%S')
            swap "$old" "$NEW_DB"
            set_mark "$DB_NAME" "switched previous=$old" \
                || log "Could not note $old on $DB_NAME: --switch-back will not know it."
            log "Switched: $DB_NAME is the restored database, the one from before is $old."
            log "Undo: ./backup_handler.sh --switch-back"
            log "Once you are sure, delete the old one: $(drop_hint "$old")" ;;
        --switch-back)
            previous_db
            away=${DB_NAME}_undone_$(date +'%Y%m%d_%H%M%S')
            swap "$away" "$PREVIOUS"
            set_mark "$away" "undone" || log "Could not mark $away."
            log "Switched back: $DB_NAME is the database from before the switch, the restored one is $away."
            log "Once you are sure, delete it: $(drop_hint "$away")" ;;
        -*) fail "Unknown option: $1" ;;
        *) restore "$1" ;;
    esac
    exit 0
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
