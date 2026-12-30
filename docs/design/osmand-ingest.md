---
title: OsmAnd ingest
parent: Design
nav_order: 12
---

# OsmAnd-protocol ingest

Phones and trackers push fixes straight into `km_positions` without Traccar. Code is the authority; this records the decisions.

## Split

- **Receiver: webservice, `/api/osmand`.** Public route; the device's unique id is the credential. Only this exact path is served (a trailing slash gets a 308 to it); Traccar's decoder accepts any path, so a client set up for Traccar needs `/api/osmand` added to its server URL. Bodies are capped by adapter-node's `BODY_SIZE_LIMIT` (512 KB): JSON parsing blocks the event loop for every UI user, and a 50-fix batch is about 20 KB. Rows go in with `source='osmand'` devices under a `server_id` that has no data-source row in `km_connections`, so the loader never fetches for it.
- **Housekeeping: loader, push units.** A push unit is an enabled `km_devices` row with `source <> 'traccar'` whose `server_id` has no enabled data source (`push_units` in `loader/loader.py`). Rows arrive with `is_spike` NULL and the pruner reads only despiked rows, so the loader despikes them, publishes the frontier, sets `last_fixtime` and trims/reaps like for Traccar devices.
- **Runs in the spawn pool.** Despike is pure Python; inline in the supervisor it would stall Traccar dispatch. A push unit enters the normal tier of the `run_tick` scan when the device has pending rows, shares the one-in-flight/eviction bookkeeping, and has cursor equal to target so it is never requeued within a pass. Priority Traccar units go first.
- The main loop ticks when there is a Traccar source or a push unit, and idles otherwise; idle, it still purges the rows of deleted devices.
- Tracks from files are push units too: [track-import](track-import.md).

## Protocol parity

Same as Traccar's OsmAnd decoder, except the path (see above).

- Query, or form body when the query is empty: `id`/`deviceid` is `km_devices.unique_id`; `lat`+`lon` or `location=lat,lon`; `speed` in knots, stored verbatim; `bearing`/`heading`; `batt` is `batteryLevel`; other keys become attributes (numeric to float, `true`/`false` to bool). `valid` is not stored, invalid fixes are kept.
- `timestamp`: numeric below 2147483647 is seconds, above is ms; text with `T` is ISO 8601 (naive = UTC); otherwise `yyyy-MM-dd HH:mm:ss`, taken as UTC (Traccar uses its server zone); missing = now.
- JSON body (`Content-Type: application/json`): `device_id`, `location` as object or batch list. `coords.speed` is m/s, converted to knots, NULL when negative; negative heading is NULL. Fields Transistorsoft puts in `location` are also read from the root.
- A request without coordinates is acknowledged and stores nothing (no last-known-location fallback). `(0,0)` is dropped like `loader._row`.

## Decisions

- **CSRF-exempt, rate-limited.** `csrfGuard` skips exactly `/api/osmand` and `/api/osmand/` (the latter is 308-redirected by the router): a phone app posts forms without an Origin and carries no cookie session, so there is nothing to forge. Every request is counted at the gate per client address (`clientKey`, trusted-proxy aware), before any await, so a parallel burst cannot reach the DB past the cap: 300 per 10 minutes, then 429 for that address until the window ends, accepted fixes included. The count is given back (`rateUncount`) when the request ends 200 or 503, so only refusals (parse errors, unknown or disabled device) stay counted and an enabled device never fills it; the cost is that a legitimate phone behind the same address as a guesser waits out the window.

- **id = epoch ms of the fix.** A client retry hits the primary key and `ON CONFLICT DO NOTHING` makes it idempotent. Cost: two fixes in the same millisecond collapse to one. Ids of late uploads sit below the despiked frontier, so `push_chunk` also runs the fixtime-block despike over late pending rows; `despike_device` alone commits only ids above the frontier.
- **200 only after commit.** DB error gives 503 (clients retry), parse error 400. Unknown or disabled device is a 4xx and stores nothing, so the client keeps its buffer until an admin enables the device.
- **Phones are added by an admin.** Settings > Devices > Add device creates the `km_devices` row (`source='osmand'`) already enabled with the default coverage window, for a name and an identifier (generated, or the phone's own). `h3_enabled` stays false: processing consent is opt-in like any device. `POST /api/devices/phone` returns 409 when the identifier exists, pending auto-registered rows included; it never takes over a row. The same advisory lock as auto-registration serialises id allocation, and the row is inserted enabled with its window in that one transaction. `device_id` = `GREATEST(max+1, nextval('km_osmand_device_seq'))`, and Dismiss lifts the sequence to the dismissed id, so an id is never given to a different phone (grant caches and `(server_id, device_id)` references stay valid). Phones are added and listed under Devices only; Connections gives their number and leads there. There admins can edit a phone's name and identifier (`PATCH /api/devices/[id]/phone`, `source='osmand'` rows only, 409 on a taken identifier under the same lock); `device_id` stays, so the phone must be re-provisioned after an identifier change: until then its fixes are refused as unknown; with `osmand.auto_register` on, the old identifier comes back as a pending device: Dismiss it once the phone is re-provisioned, do not enable it (that would split the phone's history into a new device).
- **Provisioning QR.** After Add device, and from Setup on a phone's line, both under Devices, the page shows a QR (`uqr`, rendered client-side) that Traccar Client scans: `/api/osmand?id=<id>` plus the settings in `osmand.qr_params` (km_settings, a JSON object; QR settings on the phone section), parsed by its `ConfigurationService.applyUri`. Its defaults are not the client app's first-run values; buffer and prefer_platform_providers go in only when set (left out, the client keeps its value); the other seven are required in a stored value. The settings API validates the object (`validateQrParams`): known keys only, accuracy one of the client's four, whole numbers in range, heartbeat 0 or at least 60 s (the client's minimum).
- **Auto-registration is a switch, off by default.** `osmand.auto_register` (km_settings; edited on the phone section). Off: an unknown id is refused (4xx, counted by the limiter) and no row is created, so nobody can fill the pending slots. On: an unknown id becomes a disabled device (name = unique id, `h3_enabled` false) while fewer than `OSMAND_MAX_PENDING` (20) disabled devices exist for the server_id. The setting is read, uncached, on every refused result (unknown and disabled alike, so timing does not tell them apart), never for an accepted fix. It is no env var: an env default would silently outlive the admin's switch.
- **Dismiss clears junk.** Settings > Devices offers Dismiss for a disabled OsmAnd device with no fix time, beside Accept (coverage `window`). `POST /api/devices/[id]/dismiss` deletes the row (and its `km_device_access` rows) only when no `km_positions` and no `km_pruned` row exists; the check is in the DELETE itself, so the archive is never touched.
- **No per-request `km_devices` write.** A `last_fixtime` UPDATE takes a row lock per device and serialises concurrent requests. The loader sets it forward-only once per tick, so it lags by up to one tick.
- **Retention is the loader's.** Coverage-window trim and opt-in retention use `reap_below` for push units too, gated on the pruner having archived the rows.

## Live relay

- **In-process push, no polling.** After `ingest()` commits (never before), the receiver emits one event per request on an `EventEmitter` kept on `globalThis` under `Symbol.for('kalamaps.pushPositionBus')` (`src/lib/shared/pushBus.ts`). The receiver and `src/server.ts` are separate bundles of one process, so the registry symbol is what they share. Nothing listening (vite dev without `server.ts`) is a no-op.
- **Every session socket subscribes** (`createPushRelay`, `src/lib/shared/pushRelay.ts`) and checks each event against `allowedDeviceIds(serverId, user)` for the event's `server_id`; admins see all. The allowed set is cached per server for the socket and reloaded at the socket's re-check, so a revoked grant stops delivery within `KM_WS_RECHECK_S`. This works with no Traccar upstream. There is deliberately no `km_connections` row for the push server: a second enabled connection would make `resolveSoleTraccarRelay` return null and end the Traccar feed of local accounts.
- **Initial state on connect** like Traccar's: one frame per server with a `devices` array (id, name, status, lastUpdate; push devices by the loader's push-unit rule) and the newest stored fix of each visible device ([dataflow](../dataflow.md), "Last known positions").
- The device the viewer follows gets each event at once, the others at most once a second with the newest fix per device.
- Frames are `{"serverId":"osmand","devices":[{id,status:"online",lastUpdate}],"positions":[...]}`, positions in Traccar's shape (speed in knots as stored), the same tag the Traccar feed carries, so the client keys them as `osmand:<id>`. The `devices` entry has no name on purpose: the client merges device entries over the stored one, so the name from the initial frame stays.
- **Status is derived from fixes.** A delivered event marks the device `online` with `lastUpdate` = its newest fix time. Each socket remembers the newest fix time of every push device it has sent and, once a minute, sends `{id, status:"offline"}` for those older than `PUSH_ONLINE_MS` (5 min), once per transition; the next fix turns the device online again. A device whose fixes are replayed late (old fix times) flips online then offline within one check.

## Known gaps

- Live relay, what it does not cover (the history backfill is `/api/live-bridge`, which reads push devices from `km_positions`): the `/api/devices/details` snapshot is Traccar-only but for the stored power readout, so status and `lastUpdate` for push devices come only from the initial frame and the live frames (online on a fix, offline after 5 minutes without one, as above). A share link's socket carries the pushed fixes of its one device (`createSharePush`). The initial frame marks a device online when its newest fix is under 5 minutes old.
