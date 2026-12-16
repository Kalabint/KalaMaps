import { json, error, type RequestEvent } from '@sveltejs/kit';
import { logger, genReqId } from '$lib/logger';
import { resolvePulseScope } from '$lib/server/pulseScope';
import { queryPulsePlaces } from '$lib/server/storage/pulsePlaces';
import { clampDays, sanitiseZone } from '$lib/utils/pulseWindow';

/**
 * GET /api/pulse/places?device=<server:id>&tz=<zone>&days=<n> — the places map of
 * one device: its known places, the departures per local hour from each (range
 * and the 56 days before it, apart), where those trips went, and the usual H3
 * cells. Windows, `days` parsing and the grant rule are /api/pulse/routine's.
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
		const places = await queryPulsePlaces(
			dev.serverId,
			dev.deviceId,
			sanitiseZone(url.searchParams.get('tz')),
			clampDays(url.searchParams.get('days'))
		);
		return json(places);
	} catch (e) {
		logger.warn(`API /api/pulse/places [${reqId}] failed`, { error: String(e) });
		throw error(500, 'places failed');
	}
}
