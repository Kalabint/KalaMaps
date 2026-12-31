#!/bin/sh
# Writes what nginx.conf includes from the environment, into /tmp (the rest is read only),
# then runs nginx with it and with the arguments given here.
set -eu
host=$(printf %s "${KM_DOOR_HOST:?}" | sed 's/\./\\./g')
printf 'server_name "~^%s$";\n' "$host" >/tmp/km-host.conf
printf 'upstream kalamaps { server %s; }\n' "${KM_DOOR_TARGET:?}" >/tmp/km-upstream.conf
exec nginx -e /dev/stderr -c "$(dirname "$0")/nginx.conf" "$@"
