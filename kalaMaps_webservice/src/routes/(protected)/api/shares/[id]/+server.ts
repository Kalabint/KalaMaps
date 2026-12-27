import { error, json, type RequestEvent } from '@sveltejs/kit';
import { audit } from '$lib/server/security/audit';
import { endOwnShare } from '$lib/server/security/shareToken';

/** DELETE /api/shares/{id}: ends the caller's own link, or removes it once it is over. */
export async function DELETE(event: RequestEvent) {
	const user = event.locals.user!;
	const id = event.params.id!;
	const done = await endOwnShare(user.id, id);
	if (!done) throw error(404, 'Not found');
	await audit(user, done === 'ended' ? 'share.revoke' : 'share.delete', 'share-link', {
		token_hash_prefix: id.slice(0, 12)
	});
	return json({ done });
}
