import { error, json, type RequestEvent } from '@sveltejs/kit';
import { createPlace, listPlaces } from '$lib/server/storage/places';
import { parsePlaceInput, PLACES_MAX } from '$lib/utils/places';

/**
 * GET: the caller's own places. POST: name one. The user id comes from the
 * session (or the key's owner), never from the request.
 */
export async function GET(event: RequestEvent) {
	return json({ places: await listPlaces(event.locals.user!.id) });
}

export async function POST(event: RequestEvent) {
	const input = parsePlaceInput(await event.request.json().catch(() => null));
	if (typeof input === 'string') throw error(400, input);
	const place = await createPlace(event.locals.user!.id, input);
	if (!place) throw error(409, `At most ${PLACES_MAX} places`);
	return json({ place }, { status: 201 });
}
