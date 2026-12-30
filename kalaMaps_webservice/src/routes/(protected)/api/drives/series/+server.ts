import { error, json, type RequestEvent } from '@sveltejs/kit';
import { requireDeviceParam } from '$lib/server/security/permissions';
import { queryDriveAlarms, queryDriveSeries } from '$lib/server/storage/drives';

/** Longest drive a chart may load, hours. */
const MAX_SPAN_H = 24;

/**
 * GET /api/drives/series?device=&from=&to=[&more=1|&only=alarms]
 *
 * Columns for one drive's chart: t (epoch ms), kmh, and each row the positions
 * have a value for; `more=1` adds the other numbers they carry (queryDriveSeries).
 * `only=alarms` answers `{alarms}` alone, for the map's marks.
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
	if (event.url.searchParams.get('only') === 'alarms') {
		return json({ alarms: await queryDriveAlarms(serverId, deviceId, from, to) });
	}
	const more = event.url.searchParams.get('more') === '1';
	return json(await queryDriveSeries(serverId, deviceId, from, to, more));
}
