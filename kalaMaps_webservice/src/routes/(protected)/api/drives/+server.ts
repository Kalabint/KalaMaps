import { error, json, type RequestEvent } from '@sveltejs/kit';
import { requireDeviceParam } from '$lib/server/security/permissions';
import { queryDrives } from '$lib/server/storage/drives';
import { sanitiseZone } from '$lib/utils/pulseWindow';

/**
 * GET /api/drives?device=&from=&to=[&tz=]
 *
 * Drives STARTING in [from, to), newest first (queryDrives), over any range: the kept
 * figures are read in pieces. The page pages backwards one window at a time.
 */
export async function GET(event: RequestEvent) {
	const { serverId, deviceId } = await requireDeviceParam(event);
	const { from, to } = window(event.url);
	const tz = sanitiseZone(event.url.searchParams.get('tz'));
	return json({ drives: await queryDrives(tz, serverId, deviceId, from, to) });
}

function window(url: URL): { from: Date; to: Date } {
	const from = new Date(url.searchParams.get('from') ?? '');
	const to = new Date(url.searchParams.get('to') ?? '');
	if (isNaN(from.getTime()) || isNaN(to.getTime()) || to <= from) {
		throw error(400, 'from and to must be ISO times, from < to');
	}
	// No fix is older than 1970, and the read lists every day of the window.
	return { from: new Date(Math.max(0, from.getTime())), to };
}
