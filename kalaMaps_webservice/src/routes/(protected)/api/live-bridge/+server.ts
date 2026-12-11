import { json, type RequestEvent } from '@sveltejs/kit';
import {
	resolveTraccarRelay,
	resolveSoleTraccarRelay,
	allowedDeviceIds,
	fetchTraccarCategories,
	fetchTraccarWindow
} from '$lib/shared/relayDb';
import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { deviceRefKey } from '$lib/deviceRef';
import { bridgeWindow } from '$lib/shared/liveTrail';

/**
 * Live-trail bridge: the recent positions the map is blind to. On load: newer
 * than the pruned/MVT layer, older than the first live WS frame. After a socket
 * loss, a hidden page or going offline: the fixes sent while the page was away
 * (`from`, epoch ms, asked by liveBackfill.ts). Fetched server-side from the
 * viewer's login-provenance Traccar (same resolver + device authz as the WS
 * relay, service token never leaves the server) and returned as one WS-shaped
 * { positions } payload for the client trail seed.
 *
 * Purely visual: no DB writes — the loader fills the archive independently. This
 * pipeline-independence is the whole point: the trail comes STRAIGHT from
 * Traccar, so a coverage gap in the loader/pruner pipeline can't dead the trail.
 *
 * Sizing envelope: <= 200 devices x 1 fix/s; the default 10 min is
 * ~120k points, a `from` reaching the 60 min cap ~720k.
 * - window bounded by bridgeWindow: [max(from, now - LIVE_TRAIL_MAX_AGE_MS), now],
 *   the last 10 min without a usable `from`. That bounded from/to goes to
 *   fetchTraccarWindow, which owns the no-`limit` / no-unbounded-range rule
 * - only devices with a fix inside the window (km_devices.last_fixtime) are
 *   fetched — offline/dead trackers cost nothing, admins included
 * - the shared helper runs the upstream reads in bounded batches, never one
 *   burst per fleet
 * - positions are projected to the few fields the map needs (a raw Traccar
 *   position carries an attributes blob ~5x the size)
 */
interface BridgePosition {
	deviceId: number;
	/** the upstream's server id: a device id alone is unique only within one server */
	serverId: string;
	latitude: number;
	longitude: number;
	fixTime: string;
	/** knots, as Traccar sends it */
	speed: number;
	/** as Traccar sends it; absent when Traccar omits it */
	altitude?: number;
}

export async function GET(event: RequestEvent) {
	const user = event.locals.user!;
	// Same upstream resolution as the WS relay: login provenance first, then the
	// sole enabled connection for local accounts / unmatched issuers.
	const target =
		(user.oidcIssuer ? await resolveTraccarRelay(user.oidcIssuer) : null) ??
		(await resolveSoleTraccarRelay());
	if (!target) return json({ positions: [], categories: {} });

	const { from, to } = bridgeWindow(event.url.searchParams.get('from'));

	// Devices worth bridging = the viewer's set INTERSECT devices with a fix in
	// the window (admins: all such devices on the server).
	const allowed = await allowedDeviceIds(target.serverId, user.id, user.isAdmin);
	// The live markers' icons: one /devices read, the viewer's devices only.
	const categories = Object.fromEntries(
		Object.entries(await fetchTraccarCategories(target))
			.filter(([id]) => allowed === null || allowed.has(Number(id)))
			// keyed by deviceRefKey, like every live-layer store
			.map(([id, category]) => [
				deviceRefKey({ serverId: target.serverId, deviceId: Number(id) }),
				category
			])
	);
	const r = await kmQuery<{ device_id: string }>(
		`SELECT device_id FROM km_devices
		 WHERE server_id = $1 AND last_fixtime >= $2
		 ${allowed === null ? '' : 'AND device_id = ANY($3::bigint[])'}`,
		allowed === null ? [target.serverId, from] : [target.serverId, from, [...allowed]]
	);
	const deviceIds = r.rows.map((row) => parseInt(row.device_id));
	if (deviceIds.length === 0) return json({ positions: [], categories });

	// Shared bounded-window Traccar fetch (batched fan-out, from/to-only bound —
	// never a limit). Project to the few fields the map needs, then one
	// flat, time-ordered payload — the client seeds the trail from it.
	const raw = await fetchTraccarWindow(target, deviceIds, from, to);
	const positions: BridgePosition[] = raw
		.map((p) => ({
			deviceId: p.deviceId,
			serverId: target.serverId,
			latitude: p.latitude,
			longitude: p.longitude,
			fixTime: p.fixTime,
			speed: p.speed ?? 0,
			altitude: p.altitude
		}))
		.sort((a, b) => new Date(a.fixTime).getTime() - new Date(b.fixTime).getTime());
	return json({ positions, categories });
}
