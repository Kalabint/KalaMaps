import { json, type RequestEvent } from '@sveltejs/kit';
import {
	resolveTraccarRelay,
	resolveSoleTraccarRelay,
	allowedDeviceIds
} from '$lib/shared/relayDb';
import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { logger } from '$lib/logger';

/**
 * Live-trail bridge: the recent positions the map is blind to on load — newer
 * than the pruned/MVT layer, older than the first live WS frame. Fetched
 * server-side from the viewer's login-provenance Traccar (same resolver +
 * device authz as the WS relay, service token never leaves the server) and
 * returned as one WS-shaped { positions } payload for the client trail seed.
 *
 * Purely visual: no DB writes — the loader fills the archive independently.
 *
 * Sizing envelope: <= 200 devices x 10 min x 1 fix/s ~ 120k points.
 * - window FIXED at 10 min ( /api/positions ignores `limit`; from/to is the
 *   only bound — an unbounded range once OOM-killed the Traccar JVM)
 * - only devices with a fix inside the window (km_devices.last_fixtime) are
 *   fetched — offline/dead trackers cost nothing, admins included
 * - upstream fetches run in small batches, never one burst per fleet
 * - positions are projected to the four fields the trail needs (a raw Traccar
 *   position carries an attributes blob ~5x the size)
 */
const BRIDGE_WINDOW_MIN = 10;
const FETCH_BATCH = 8;

interface BridgePosition {
	deviceId: number;
	latitude: number;
	longitude: number;
	fixTime: string;
}

export async function GET(event: RequestEvent) {
	const user = event.locals.user!;
	// Same upstream resolution as the WS relay: login provenance first, then the
	// sole enabled connection for local accounts / unmatched issuers.
	const target =
		(user.oidcIssuer ? await resolveTraccarRelay(user.oidcIssuer) : null) ??
		(await resolveSoleTraccarRelay());
	if (!target) return json({ positions: [] });

	const to = new Date();
	const from = new Date(to.getTime() - BRIDGE_WINDOW_MIN * 60_000);

	// Devices worth bridging = the viewer's set INTERSECT devices with a fix in
	// the window (admins: all such devices on the server).
	const allowed = await allowedDeviceIds(target.serverId, user.id, user.isAdmin);
	const r = await kmQuery<{ device_id: string }>(
		`SELECT device_id FROM km_devices
		 WHERE server_id = $1 AND last_fixtime >= $2
		 ${allowed === null ? '' : 'AND device_id = ANY($3::bigint[])'}`,
		allowed === null ? [target.serverId, from] : [target.serverId, from, [...allowed]]
	);
	const deviceIds = r.rows.map((row) => parseInt(row.device_id));
	if (deviceIds.length === 0) return json({ positions: [] });

	const fetchDevice = async (id: number): Promise<BridgePosition[]> => {
		try {
			const url =
				`${target.restApiBase}/positions?deviceId=${id}` +
				`&from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`;
			const res = await fetch(url, {
				headers: { Authorization: `Bearer ${target.serviceToken}`, Accept: 'application/json' }
			});
			if (!res.ok) return [];
			const body = await res.json();
			if (!Array.isArray(body)) return [];
			return body.map((p) => ({
				deviceId: p.deviceId,
				latitude: p.latitude,
				longitude: p.longitude,
				fixTime: p.fixTime
			}));
		} catch (err) {
			logger.warn('live-bridge: device fetch failed', {
				deviceId: id,
				message: err instanceof Error ? err.message : String(err)
			});
			return [];
		}
	};

	// Bounded fan-out: batches of FETCH_BATCH, never the whole fleet at once.
	const results: BridgePosition[][] = [];
	for (let i = 0; i < deviceIds.length; i += FETCH_BATCH) {
		results.push(...(await Promise.all(deviceIds.slice(i, i + FETCH_BATCH).map(fetchDevice))));
	}

	// One flat, time-ordered payload — the client seeds the trail from it.
	const positions = results
		.flat()
		.sort((a, b) => new Date(a.fixTime).getTime() - new Date(b.fixTime).getTime());
	return json({ positions });
}
