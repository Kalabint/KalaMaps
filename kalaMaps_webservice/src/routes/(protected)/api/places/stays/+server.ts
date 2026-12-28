import { error, json, type RequestEvent } from '@sveltejs/kit';
import { requireDeviceParam } from '$lib/server/security/permissions';
import { queryPlaceStays } from '$lib/server/storage/placeStays';

/**
 * GET /api/places/stays?device=&from=&to=
 *
 * One device's stays between its drives, clipped to [from, to), for the places
 * page (queryPlaceStays).
 */
export async function GET(event: RequestEvent) {
	const { serverId, deviceId } = await requireDeviceParam(event);
	const from = new Date(event.url.searchParams.get('from') ?? '');
	const to = new Date(event.url.searchParams.get('to') ?? '');
	if (isNaN(from.getTime()) || isNaN(to.getTime()) || to <= from) {
		throw error(400, 'from and to must be ISO times, from < to');
	}
	return json({ stays: await queryPlaceStays(serverId, deviceId, from, to) });
}
