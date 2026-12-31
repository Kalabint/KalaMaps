import { error, json, type RequestEvent } from '@sveltejs/kit';
import { requireDeviceParam } from '$lib/server/security/permissions';
import { queryReview } from '$lib/server/storage/review';
import { dayIn } from '$lib/server/storage/keptTrips';
import { parseReviewPeriod } from '$lib/shared/review';
import { sanitiseZone } from '$lib/utils/pulseWindow';

/**
 * GET /api/review?device=&period=start/end[&tz=]
 *
 * A range of days of one device in figures, days and hours (queryReview).
 */
export async function GET(event: RequestEvent) {
	const { serverId, deviceId } = await requireDeviceParam(event);
	const tz = sanitiseZone(event.url.searchParams.get('tz'));
	const period = parseReviewPeriod(event.url.searchParams.get('period'), dayIn(tz));
	if (!period) throw error(400, 'period must be start/end');
	return json(await queryReview(tz, serverId, deviceId, period));
}
