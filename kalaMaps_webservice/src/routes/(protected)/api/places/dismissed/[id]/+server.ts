import { error, type RequestEvent } from '@sveltejs/kit';
import { deleteDismissed } from '$lib/server/storage/places';

/** Takes a dismissal of the caller's own back; another user's id answers 404. */
export async function DELETE(event: RequestEvent) {
	const id = Number(event.params.id);
	if (!Number.isSafeInteger(id) || id <= 0 || !(await deleteDismissed(event.locals.user!.id, id)))
		throw error(404, 'No such dismissed place');
	return new Response(null, { status: 204 });
}
