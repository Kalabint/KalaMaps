import { error, json, type RequestEvent } from '@sveltejs/kit';
import { requireDeviceParam } from '$lib/server/security/permissions';
import { queryPlaceStays } from '$lib/server/storage/placeStays';
import { PLACE_PERIODS, type PlacePeriod } from '$lib/shared/foundPlaces';

/**
 * GET /api/places/stays?device=&period=30d|1y|all
 *
 * One device's stays between its drives, for the places page (queryPlaceStays).
 */
export async function GET(event: RequestEvent) {
	const { serverId, deviceId } = await requireDeviceParam(event);
	const period = event.url.searchParams.get('period') ?? '1y';
	if (!Object.hasOwn(PLACE_PERIODS, period)) throw error(400, 'period must be 30d, 1y or all');
	return json({ stays: await queryPlaceStays(serverId, deviceId, period as PlacePeriod) });
}
