import { error, json, type RequestEvent } from '@sveltejs/kit';
import { dismissPlace, listDismissed } from '$lib/server/storage/places';
import { parseCircle, PLACES_MAX } from '$lib/utils/places';

/**
 * GET: the found spots the caller has dismissed. POST: dismiss one. The user id
 * comes from the session (or the key's owner), never from the request.
 */
export async function GET(event: RequestEvent) {
	return json({ dismissed: await listDismissed(event.locals.user!.id) });
}

export async function POST(event: RequestEvent) {
	const circle = parseCircle(await event.request.json().catch(() => null));
	if (typeof circle === 'string') throw error(400, circle);
	const dismissed = await dismissPlace(event.locals.user!.id, circle);
	if (!dismissed) throw error(409, `At most ${PLACES_MAX} dismissed places`);
	return json({ dismissed }, { status: 201 });
}
