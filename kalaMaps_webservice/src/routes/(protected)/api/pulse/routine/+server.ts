import { json, error, type RequestEvent } from '@sveltejs/kit';
import { logger, genReqId } from '$lib/logger';
import { resolvePulseScope } from '$lib/server/pulseScope';
import { queryPulseRoutine } from '$lib/server/storage/pulseRoutine';
import { sanitiseZone } from '$lib/utils/pulseWindow';

/**
 * GET /api/pulse/routine?device=<server:id>&tz=<zone> — the five "about you"
 * tiles for one device: the rolling last 7 days against the 56 before. Its own
 * request because the 63-day trip query takes ~1 s and must not hold up
 * /api/pulse. Same grant rule as /api/pulse (resolvePulseScope).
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
		const routine = await queryPulseRoutine(
			dev.serverId,
			dev.deviceId,
			sanitiseZone(url.searchParams.get('tz'))
		);
		return json(routine);
	} catch (e) {
		logger.warn(`API /api/pulse/routine [${reqId}] failed`, { error: String(e) });
		throw error(500, 'routine failed');
	}
}
