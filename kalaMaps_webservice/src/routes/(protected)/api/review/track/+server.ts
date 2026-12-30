import { error, json, type RequestEvent } from '@sveltejs/kit';
import { requireDeviceParam } from '$lib/server/security/permissions';
import { queryReviewTrack } from '$lib/server/storage/review';
import { parseReviewPeriod } from '$lib/shared/review';
import { sanitiseZone } from '$lib/utils/pulseWindow';

/** GET /api/review/track?device=&period=[&tz=]: the ways of the period from a coarse tier. */
export async function GET(event: RequestEvent) {
	const { serverId, deviceId } = await requireDeviceParam(event);
	const period = parseReviewPeriod(event.url.searchParams.get('period'));
	if (!period) throw error(400, 'period must be YYYY-MM, YYYY or all');
	const tz = sanitiseZone(event.url.searchParams.get('tz'));
	return json(await queryReviewTrack(tz, serverId, deviceId, period));
}
