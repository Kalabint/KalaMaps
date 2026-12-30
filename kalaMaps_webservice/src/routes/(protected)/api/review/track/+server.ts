import { error, json, type RequestEvent } from '@sveltejs/kit';
import { requireDeviceParam } from '$lib/server/security/permissions';
import { queryReviewTrack, type TrackPart } from '$lib/server/storage/review';
import { parseReviewPeriod } from '$lib/shared/review';
import { sanitiseZone } from '$lib/utils/pulseWindow';

/** `view=w,s,e,n` with `tier=`: that part of the ways alone, finer. */
function partOf(url: URL): TrackPart | undefined {
	const raw = url.searchParams.get('view');
	if (raw === null) return;
	const view = raw.split(',').map(Number) as TrackPart['view'];
	const tier = Number(url.searchParams.get('tier'));
	if (view.length !== 4 || !view.every(Number.isFinite) || !Number.isInteger(tier))
		throw error(400, 'view must be w,s,e,n with a whole tier');
	return { view, tier };
}

/**
 * GET /api/review/track?device=&period=[&tz=][&view=&tier=]: the ways of the
 * period from a coarse tier.
 */
export async function GET(event: RequestEvent) {
	const { serverId, deviceId } = await requireDeviceParam(event);
	const period = parseReviewPeriod(event.url.searchParams.get('period'));
	if (!period) throw error(400, 'period must be YYYY-MM, YYYY or all');
	const tz = sanitiseZone(event.url.searchParams.get('tz'));
	const part = partOf(event.url);
	return json(await queryReviewTrack(tz, serverId, deviceId, period, new Date(), part));
}
