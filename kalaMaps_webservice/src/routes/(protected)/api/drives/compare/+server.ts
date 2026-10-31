import { error, json, type RequestEvent } from '@sveltejs/kit';
import { requireDeviceParam } from '$lib/server/security/permissions';
import { queryDriveCompare } from '$lib/server/storage/drives';

/** Longest drive that gets compared, hours. */
const MAX_SPAN_H = 24;

/**
 * GET /api/drives/compare?device=&from=&to=
 *
 * One drive against the device's own earlier passes of the same route, same
 * direction and pace (queryDriveCompare). null when the drive has too few fixes.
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
	return json(await queryDriveCompare(serverId, deviceId, from, to));
}
