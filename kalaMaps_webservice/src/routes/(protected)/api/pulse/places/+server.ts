import { json, error, type RequestEvent } from '@sveltejs/kit';
import { logger, genReqId } from '$lib/logger';
import { resolvePulseScope } from '$lib/server/pulseScope';
import { queryPulseNewGround } from '$lib/server/storage/pulse';
import { clampDays, isoDate, sanitiseZone } from '$lib/utils/pulseWindow';

/**
 * GET /api/pulse/places?device=<server:id>&tz=<zone>&days=<n>: the new ground of
 * the Pulse places map, one device's cells first logged in the range and the
 * count ever. `days` parsing and the grant rule are /api/pulse/routine's.
 */
export async function GET(event: RequestEvent) {
	const { url } = event;
	const deviceParam = url.searchParams.get('device');
	if (!deviceParam) throw error(400, 'device required');
	const scope = await resolvePulseScope(
		event.locals.user!,
		url.searchParams.get('server'),
		deviceParam
	);
	const dev = scope[0];
	if (!dev) throw error(403, 'Not authorised for this device');
	const reqId = genReqId();
	try {
		const zone = sanitiseZone(url.searchParams.get('tz'));
		const ground = await queryPulseNewGround(
			dev.serverId,
			dev.deviceId,
			zone,
			isoDate(zone, new Date()),
			clampDays(url.searchParams.get('days'))
		);
		return json(ground);
	} catch (e) {
		logger.warn(`API /api/pulse/places [${reqId}] failed`, { error: String(e) });
		throw error(500, 'places failed');
	}
}
