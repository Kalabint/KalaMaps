#!/bin/sh
# nginx -t and the table of what passes the door, against a dummy app, in one throwaway
# container without a network: sh demo/door/test.sh [nginx image]
set -u
if [ "${1:-}" != inside ]; then
	dir=$(cd "$(dirname "$0")" && pwd)
	exec docker run --rm --network none --read-only --tmpfs /tmp --user 101:101 \
		-v "$dir:/etc/km-door:ro" "${1:-nginx:1.29-alpine}" sh /etc/km-door/test.sh inside
fi

export KM_DOOR_HOST=demo.example KM_DOOR_TARGET=127.0.0.1:3000
cat >/tmp/dummy.conf <<'CONF'
pid /tmp/dummy.pid;
error_log /tmp/dummy.log;
events {}
http {
	access_log off;
	client_body_temp_path /tmp/d_body;
	proxy_temp_path /tmp/d_proxy;
	fastcgi_temp_path /tmp/d_fastcgi;
	uwsgi_temp_path /tmp/d_uwsgi;
	scgi_temp_path /tmp/d_scgi;
	client_max_body_size 0;
	server {
		listen 127.0.0.1:3000;
		location / {
			return 200 "$request_method $request_uri|host=$http_host|xff=$http_x_forwarded_for|proto=$http_x_forwarded_proto|xfh=$http_x_forwarded_host|upgrade=$http_upgrade|connection=$http_connection|auth=$http_authorization\n";
		}
	}
}
CONF
sh /etc/km-door/start.sh -t || exit 1
# Both as daemons: nginx returns once it listens.
nginx -e /tmp/dummy.log -c /tmp/dummy.conf || exit 1
sh /etc/km-door/start.sh >/tmp/door.log 2>&1 || { cat /tmp/door.log; exit 1; }

total=0
failed=0
report() { # expected actual label
	total=$((total + 1))
	[ "$1" = "$2" ] && return
	failed=$((failed + 1))
	echo "FAIL expected $1, got $2: $3"
}
code() { # method path [curl options]; the Host header is $name
	method=$1 path=$2
	shift 2
	if [ "$method" = HEAD ]; then set -- -I "$@"; else set -- -X "$method" "$@"; fi
	curl -s -m 10 -o /dev/null -w '%{http_code}' --path-as-is -g -H "Host: ${name:-demo.example}" \
		"$@" "http://127.0.0.1:8080$path"
}
table() { # expected; lines of "METHOD path" on stdin
	while read -r method path; do
		report "$1" "$(code "$method" "$path")" "$method $path"
	done
}

table 200 <<'LIST'
GET /
HEAD /
GET /?redirect=%2Fmap
GET /login
GET /map
GET /map/
GET /map?device=osmand%3A1
GET /insights
GET /insights/drives
GET /insights/review
GET /insights/places
GET /insights/route-analysis
GET /insights/live-delta
GET /trip-replay
GET /settings/preferences
GET /settings/devices/osmand%3A1
GET /settings/devices/osmand:1/__data.json?x-sveltekit-invalidated=01
GET /tripshare/AbC_d-9
GET /__data.json
GET /map/__data.json
GET /privacy
GET /terms
GET /_app/version.json
GET /_app/immutable/chunks/Ab_c-9.DfG.js
GET /_app/immutable/assets/0.CqK2.css
GET /manifest.webmanifest
GET /icon-192.png
GET /images/logo.svg
GET /favicon.ico
GET /apple-touch-icon.png
GET /ws/traccar
GET /api/health
GET /api/devices
GET /api/devices/details
GET /api/devices/1/last?server=osmand
GET /api/devices/1/export
GET /api/drives?device_ids=osmand%3A1
GET /api/drives/series?from=a%2Fb
GET /api/h3-cells/12/1/2
GET /api/h3-flow/12/1/2
GET /api/v1/mvt/12/1/2.mvt
GET /api/trip-replay/1
GET /api/trip-replay/1/extent
GET /api/status/workers
GET /api/places/stays
GET /api/pulse/places
GET /api/user/keys
HEAD /api/devices
POST /?/login
POST /auth/logout
POST /api/route-stats
POST /api/route-cells
POST /api/cell-stats
POST /api/groove
POST /api/groove?device=osmand%3A1
POST /api/route-eta
PUT /api/user/prefs
LIST

table 403 <<'LIST'
POST /api/user/prefs
DELETE /api/user/prefs
PATCH /api/user/prefs
PUT /api/user/prefs/
PUT /api/user/prefs/x
PUT /api/user/Prefs
PUT /api/user/password
POST /api/user/keys
DELETE /api/user/keys/1
POST /api/places
PUT /api/places/1
DELETE /api/places/1
POST /api/places/dismissed
POST /api/shares
PATCH /api/shares/1
DELETE /api/shares/1
PUT /api/settings/webservice.map_zoom
DELETE /api/settings/webservice.map_zoom
GET /api/settings
GET /api/settings/x
PUT /api/tiers
POST /api/jobs
POST /api/jobs/1/cancel
POST /api/demo
DELETE /api/demo
POST /api/devices
POST /api/devices/phone
PATCH /api/devices/1/phone
DELETE /api/devices/1
PUT /api/devices/1/processing
PUT /api/devices/1/coverage
POST /api/devices/1/dismiss
POST /api/devices/import
POST /api/devices/import/files
DELETE /api/devices/deleted/osmand/1
GET /api/osmand
GET /api/osmand?id=x&lat=0&lon=0
POST /api/osmand
GET /api/osmand/
POST /api/osmand/
GET /api/osmand/__data.json
GET /API/OSMAND
GET /api/OsmAnd
GET /api/%6Fsmand
POST /api/%6Fsmand
GET /api/%6fsmand
GET /api%2Fosmand
GET /api//osmand
POST //api/osmand
GET /api/./osmand
GET /api/devices/../osmand
GET /api/devices/%2e%2e/osmand
POST /api/route-stats/../osmand
POST /api/route-stats/%2e%2e/osmand
GET /map/..%2Fapi/osmand
GET /map/%2E%2E/api/osmand
GET /api/share-tokens
POST /api/share-tokens
PUT /api/share-tokens/abc
DELETE /api/share-tokens/abc
GET /api/Share-Tokens
GET /api/share%2Dtokens
GET /api/mcp
POST /api/mcp
POST /api/mcp/
POST /API/mcp
POST /api/m%63p
GET /mcp
POST /
POST /?/setup
POST /?/register
POST /?%2Fsetup
POST /?/setup&/login
POST /?/register&/login
POST /?/login&/setup
POST /?/login&/register
POST /?x=1&/setup
POST /?/Login
POST /login?/setup
POST //?/setup
POST /__data.json?/setup
POST /map?/setup
POST /?/create
POST /settings/users/new?/save
POST /settings/users/1?/save
POST /settings/users/1?/delete
POST /settings/connections?/save
POST /settings/shares?/create
POST /tripshare/abc?/unlock
POST /auth/logout/
POST /AUTH/logout
POST /api/route-stats/
POST /api/Route-Stats
POST /api/route%2Dstats
POST /api/route-stats/__data.json
OPTIONS /api/devices
PROPFIND /
GET /auth/oidc
GET /auth/callback
GET /.env
GET /_app/../api/osmand
GET /api/devices.json
LIST

report 400 "$(code GET /api/osmand%00)" "a zero byte, which nginx itself refuses"
for name in other.example demo.example.other.example demoxexample; do
	report 403 "$(code GET /map)" "the host name $name"
done
name=demo.example:443
report 200 "$(code GET /map)" "the host name with its port"
name=
head -c 1000000 /dev/zero >/tmp/fits
head -c 1100000 /dev/zero >/tmp/large
report 200 "$(code POST /api/route-stats --data-binary @/tmp/fits)" "a body under 1 MB"
report 413 "$(code POST /api/route-stats --data-binary @/tmp/large)" "a body over 1 MB"

seen() { # label, wanted part of the dummy's line, then curl options and the URL
	label=$1 want=$2
	shift 2
	got=$(curl -s -m 10 -H 'Host: demo.example' "$@")
	total=$((total + 1))
	case "$got|" in
	*"$want|"*) ;;
	*)
		failed=$((failed + 1))
		echo "FAIL $label: wanted '$want' in '$got'"
		;;
	esac
}
url=http://127.0.0.1:8080

# A refusal in words, in the shape its reader takes.
said='"message":"The demo does not save this."'
seen "a refused call" "{$said}|403 application/json" -X POST -w '|%{http_code} %{content_type}' $url/api/places
seen "a refused read" "{$said}|403 application/json" -w '|%{http_code} %{content_type}' $url/api/settings/x.gif
seen "a refused form of the app" "{\"type\":\"error\",\"error\":{$said}}|403 application/json" -X POST -H 'x-sveltekit-action: true' -w '|%{http_code} %{content_type}' "$url/settings/shares?/create"
seen "a refused plain form" "|403 text/plain" -X POST -w '|%{http_code} %{content_type}' "$url/settings/shares?/create"
seen "forwarded address unchanged" "xff=192.0.2.7, 198.51.100.9" -H 'X-Forwarded-For: 192.0.2.7, 198.51.100.9' $url/map
seen "no address made up" "xff=" $url/map
seen "https" "proto=https" -H 'X-Forwarded-Proto: http' $url/map
seen "the host, not a sent one" "xfh=demo.example" -H 'X-Forwarded-Host: other.example' $url/map
seen "no access key" "auth=" -H 'Authorization: Bearer x' $url/map
seen "no access key for the data" "auth=" -H 'Authorization: Bearer x' $url/api/devices
seen "the path as written" "GET /settings/devices/osmand%3A1?a=%2F" --path-as-is "$url/settings/devices/osmand%3A1?a=%2F"
seen "the live socket upgrades" "upgrade=websocket|connection=upgrade" -H 'Connection: Upgrade' -H 'Upgrade: websocket' $url/ws/traccar
seen "nothing else upgrades" "upgrade=|connection=close" -H 'Connection: Upgrade' -H 'Upgrade: websocket' $url/map

# The log names the visitor first and the asking proxy last.
logged() { # label, the line's start, path [curl options]
	label=$1 start=$2 path=$3
	shift 3
	curl -s -m 10 -o /dev/null -H 'Host: demo.example' "$@" "$url$path"
	line=$(grep -F "GET $path " /tmp/door.log)
	case "$line" in
	"$start - "*" via 127.0.0.1") report ok ok "$label" ;;
	*) report "$start - ... via 127.0.0.1" "$line" "$label" ;;
	esac
}
logged "the log: the proxy's right-most entry" 198.51.100.9 /map?log=1 -H 'X-Forwarded-For: 192.0.2.7, 198.51.100.9'
logged "the log: IPv6" 2001:db8::7 /map?log=2 -H 'X-Forwarded-For: 2001:db8::7'
logged "the log: a refused request" 198.51.100.9 /api/log-3 -H 'X-Forwarded-For: 198.51.100.9'
logged "the log: no proxy" 127.0.0.1 /map?log=4

echo "door: $((total - failed)) of $total passed"
[ $failed -eq 0 ]
