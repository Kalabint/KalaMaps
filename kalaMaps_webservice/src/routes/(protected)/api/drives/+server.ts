import { error, json, type RequestEvent } from '@sveltejs/kit';
import { requireDeviceParam } from '$lib/server/security/permissions';
import { queryDrives } from '$lib/server/storage/drives';
import { sanitiseZone } from '$lib/utils/pulseWindow';

/** Widest window one request may read, days. */
const MAX_WINDOW_D = 31;

/**
 * GET /api/drives?device=&from=&to=[&tz=]
 *
 * Drives STARTING in [from, to), newest first (queryDrives). The page pages
 * backwards through a range one window at a time.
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
	if (to.getTime() - from.getTime() > MAX_WINDOW_D * 86_400_000) {
		throw error(400, `window longer than ${MAX_WINDOW_D} days`);
	}
	return { from, to };
}
