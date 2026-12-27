import { error, json, type RequestEvent } from '@sveltejs/kit';
import { audit } from '$lib/server/security/audit';
import { deleteKey } from '$lib/server/security/apiKeys';

/** DELETE /api/user/keys/[id]: one of the session user's own keys. */
export async function DELETE(event: RequestEvent) {
	const user = event.locals.user!;
	const id = Number(event.params.id);
	if (!Number.isSafeInteger(id) || id <= 0) throw error(400, 'Invalid key id');
	const name = await deleteKey(user.id, id);
	// Another account's key answers like one that does not exist.
	if (name === null) throw error(404, 'No such key');
	await audit(user, 'api-key-delete', `apikey:${id}`, { name });
	return json({ ok: true });
}
