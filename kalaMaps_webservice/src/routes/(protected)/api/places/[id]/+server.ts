import { error, json, type RequestEvent } from '@sveltejs/kit';
import { deletePlace, updatePlace } from '$lib/server/storage/places';
import { parsePlaceInput } from '$lib/utils/places';

/** PUT and DELETE of the caller's own place; another user's id answers 404. */
function placeId(event: RequestEvent): number {
	const id = Number(event.params.id);
	if (!Number.isSafeInteger(id) || id <= 0) throw error(404, 'No such place');
	return id;
}

export async function PUT(event: RequestEvent) {
	const id = placeId(event);
	const input = parsePlaceInput(await event.request.json().catch(() => null));
	if (typeof input === 'string') throw error(400, input);
	const place = await updatePlace(event.locals.user!.id, id, input);
	if (!place) throw error(404, 'No such place');
	return json({ place });
}

export async function DELETE(event: RequestEvent) {
	if (!(await deletePlace(event.locals.user!.id, placeId(event))))
		throw error(404, 'No such place');
	return new Response(null, { status: 204 });
}
