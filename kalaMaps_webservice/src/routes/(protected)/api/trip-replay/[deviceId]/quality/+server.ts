import { error, json } from '@sveltejs/kit';
import type { RequestEvent } from '@sveltejs/kit';
import { authorizeDevices } from '$lib/server/security/permissions';
import { queryTripQuality } from '$lib/server/storage/tripQuality';

/** Longest window measured: as /extent can answer, its widest scan to each side. */
const MAX_SPAN_MS = 144 * 3600_000;

/**
 * GET /api/trip-replay/:deviceId/quality?from=<iso>&to=<iso>[&server=]
 *
 * The data quality of a window /extent answered: an extra the drive's card does
 * not wait for. Same auth as /extent.
 */
export async function GET(event: RequestEvent) {
	const { params, url } = event;

	const deviceId = parseInt(params.deviceId!);
	if (isNaN(deviceId)) throw error(400, 'Invalid device ID');
	const serverId = url.searchParams.get('server');

	const authResult = await authorizeDevices(event);
	if (!authResult.authorized) throw error(401, authResult.reason || 'Unauthorized');
	const allowed = authResult.allowedDevices ?? [];
	const match = serverId
		? allowed.find((d) => d.serverId === serverId && d.deviceId === deviceId)
		: allowed.find((d) => d.deviceId === deviceId);
	if (!match) throw error(403, 'Not authorised for this device');

	const from = new Date(url.searchParams.get('from') ?? '');
	const to = new Date(url.searchParams.get('to') ?? '');
	const span = to.getTime() - from.getTime();
	if (!(span >= 0 && span <= MAX_SPAN_MS)) {
		throw error(400, 'from and to are required (ISO times, at most 144 h apart)');
	}

	return json({ quality: await queryTripQuality(match.serverId, deviceId, from, to) });
}
