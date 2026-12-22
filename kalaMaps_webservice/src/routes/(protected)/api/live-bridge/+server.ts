import { json, type RequestEvent } from '@sveltejs/kit';
import {
	resolveTraccarRelay,
	resolveSoleTraccarRelay,
	allowedDeviceIds,
	fetchTraccarCategories,
	fetchTraccarWindow,
	fetchPushedWindow
} from '$lib/shared/relayDb';
import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { bridgeWindow } from '$lib/shared/liveTrail';
import { parseDeviceRefKey } from '$lib/deviceRef';
import { logger } from '$lib/logger';

/**
 * Live-trail bridge: the recent positions the map is blind to. On load: newer
 * than the pruned/MVT layer, older than the first live WS frame. After a socket
 * loss, a hidden page or going offline: the fixes sent while the page was away
 * (`from`, epoch ms, asked by liveBackfill.ts). `device` ("server:id") narrows
 * the answer to that device. Returned as one WS-shaped { positions } payload for
 * the client trail seed, from two sources:
 * - Traccar devices: fetched server-side from the viewer's login-provenance
 *   Traccar (same resolver + device authz as the WS relay, service token never
 *   leaves the server). The trail comes STRAIGHT from Traccar, so a coverage gap
 *   in the loader/pruner pipeline can't dead it.
 * - push devices: from km_positions, which the webservice writes on receipt
 *   (fetchPushedWindow, at most one fix per second and device).
 * A position whose server is not the answer's `serverId` carries its own. One
 * source failing leaves the other's positions; with nothing left to send the
 * failure is the answer's, so the client asks again.
 *
 * Purely visual: no DB writes — the loader fills the archive independently.
 *
 * Sizing envelope: <= 200 devices x 1 fix/s; the default 10 min is
 * ~120k points, a `from` reaching the 60 min cap ~720k.
 * - window bounded by bridgeWindow: [max(from, now - LIVE_TRAIL_MAX_AGE_MS), now],
 *   the last 10 min without a usable `from`. That bounded from/to goes to
 *   fetchTraccarWindow, which owns the no-`limit` / no-unbounded-range rule
 * - only devices with a fix inside the window (km_devices.last_fixtime) are
 *   read — offline/dead trackers cost nothing, admins included
 * - the shared helper runs the upstream reads in bounded batches, never one
 *   burst per fleet
 * - positions are projected to the few fields the map needs (a raw Traccar
 *   position carries an attributes blob ~5x the size)
 */
interface BridgePosition {
	/** set when it is not the answer's serverId */
	serverId?: string;
	deviceId: number;
	latitude: number;
	longitude: number;
	fixTime: string;
	/** knots, as Traccar sends it and km_positions stores it */
	speed: number;
	/** as Traccar sends it; absent when Traccar omits it */
	altitude?: number;
}

export async function GET(event: RequestEvent) {
	const user = event.locals.user!;
	const deviceParam = event.url.searchParams.get('device');
	const only = deviceParam === null ? undefined : parseDeviceRefKey(deviceParam);
	if (only === null) return json({ serverId: null, positions: [], categories: {} });
	const { from, to } = bridgeWindow(event.url.searchParams.get('from'));

	let serverId: string | null = null;
	let categories: Record<string, string> = {};

	async function fromTraccar(): Promise<BridgePosition[]> {
		// Same upstream resolution as the WS relay: login provenance first, then the
		// sole enabled connection for local accounts / unmatched issuers.
		const target =
			(user.oidcIssuer ? await resolveTraccarRelay(user.oidcIssuer) : null) ??
			(await resolveSoleTraccarRelay());
		if (!target) return [];
		serverId = target.serverId;
		if (only && only.serverId !== target.serverId) return [];

		// Devices worth bridging = the viewer's set INTERSECT devices with a fix in
		// the window (admins: all such devices on the server).
		const allowed = await allowedDeviceIds(target.serverId, user.id, user.isAdmin);
		// The live markers' icons: one /devices read, the viewer's devices only.
		categories = Object.fromEntries(
			Object.entries(await fetchTraccarCategories(target)).filter(
				([id]) => allowed === null || allowed.has(Number(id))
			)
		);
		const params: unknown[] = [target.serverId, from];
		let where = 'server_id = $1 AND last_fixtime >= $2';
		if (allowed !== null) where += ` AND device_id = ANY($${params.push([...allowed])}::bigint[])`;
		if (only) where += ` AND device_id = $${params.push(only.deviceId)}`;
		const r = await kmQuery<{ device_id: string }>(
			`SELECT device_id FROM km_devices WHERE ${where}`,
			params
		);
		const deviceIds = r.rows.map((row) => parseInt(row.device_id));
		if (deviceIds.length === 0) return [];

		// Shared bounded-window Traccar fetch (batched fan-out, from/to-only bound —
		// never a limit). Project to the few fields the map needs.
		const raw = await fetchTraccarWindow(target, deviceIds, from, to);
		return raw.map((p) => ({
			deviceId: p.deviceId,
			latitude: p.latitude,
			longitude: p.longitude,
			fixTime: p.fixTime,
			speed: p.speed ?? 0,
			altitude: p.altitude
		}));
	}

	const [traccar, pushed] = await Promise.allSettled([
		fromTraccar(),
		fetchPushedWindow(from, to, user, only)
	]);
	const positions: BridgePosition[] = (traccar.status === 'fulfilled' ? traccar.value : []).concat(
		pushed.status === 'fulfilled'
			? pushed.value.map((p) => (p.serverId === serverId ? { ...p, serverId: undefined } : p))
			: []
	);
	for (const source of [traccar, pushed]) {
		if (source.status !== 'rejected') continue;
		if (positions.length === 0) throw source.reason;
		logger.warn('live-bridge: one source failed', source.reason);
	}
	// One flat, time-ordered payload — the client seeds the trail from it.
	positions.sort((a, b) => new Date(a.fixTime).getTime() - new Date(b.fixTime).getTime());
	return json({ serverId, positions, categories });
}
