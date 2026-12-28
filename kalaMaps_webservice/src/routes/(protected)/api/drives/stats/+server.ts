import { error, json, type RequestEvent } from '@sveltejs/kit';
import { requireDeviceParam } from '$lib/server/security/permissions';
import { queryWindowStats } from '$lib/server/storage/drives';

/** Longest window one drive may span, hours. */
const MAX_SPAN_H = 72;

/**
 * GET /api/drives/stats?device=&from=&to=
 *
 * The totals of exactly this window, as the drive card shows them: a drive of
 * the list has the list's figures (queryWindowStats). null for fewer than two
 * fixes.
 */
export async function GET(event: RequestEvent) {
	const { serverId, deviceId } = await requireDeviceParam(event);
	const from = new Date(event.url.searchParams.get('from') ?? '');
	const to = new Date(event.url.searchParams.get('to') ?? '');
	if (isNaN(from.getTime()) || isNaN(to.getTime()) || to < from) {
		throw error(400, 'from and to must be ISO times, from <= to');
	}
	if (to.getTime() - from.getTime() > MAX_SPAN_H * 3_600_000) {
		throw error(400, `span longer than ${MAX_SPAN_H} h`);
	}
	return json({ stats: await queryWindowStats(serverId, deviceId, from, to) });
}
