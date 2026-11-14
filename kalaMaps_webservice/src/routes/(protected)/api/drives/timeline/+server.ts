import { json, type RequestEvent } from '@sveltejs/kit';
import { requireDeviceParam } from '$lib/server/security/permissions';
import { queryDriveTimeline } from '$lib/server/storage/drives';
import { isoDate } from '$lib/server/storage/pulse';
import { sanitiseZone } from '$lib/utils/pulseWindow';

/**
 * GET /api/drives/timeline?device=[&tz=]
 *
 * `days`: [local day, activity] for every day of the device's history with any
 * (queryDriveTimeline; activity is a relative measure, not km).
 */
export async function GET(event: RequestEvent) {
	const { serverId, deviceId } = await requireDeviceParam(event);
	const tz = sanitiseZone(event.url.searchParams.get('tz'));
	const days = await queryDriveTimeline(tz, serverId, deviceId);
	return json({ today: isoDate(tz, new Date()), days });
}
