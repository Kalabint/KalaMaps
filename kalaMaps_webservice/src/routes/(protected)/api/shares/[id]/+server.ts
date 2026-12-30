import { error, json, type RequestEvent } from '@sveltejs/kit';
import { audit } from '$lib/server/security/audit';
import { endOwnShare } from '$lib/server/security/shareToken';
import { changeShare, parseShareChange, readShare } from '$lib/server/shareMake';

/**
 * GET /api/shares/{id}: the switches of a running link (shared/shareRequest.ts),
 * for its maker or an administrator.
 */
export async function GET(event: RequestEvent) {
	const settings = await readShare(event.locals.user!, event.params.id!);
	if (!settings) throw error(404, 'Not found');
	return json(settings);
}

/** PATCH /api/shares/{id}: change them; only what the body names. */
export async function PATCH(event: RequestEvent) {
	const user = event.locals.user!;
	const id = event.params.id!;
	const change = parseShareChange(await event.request.json().catch(() => null));
	if (typeof change === 'string') throw error(400, change);
	const done = await changeShare(user, id, change);
	if (done === null) throw error(404, 'Not found');
	if (typeof done === 'string') throw error(400, done);
	const { password, ...switches } = change;
	await audit(user, 'share.update', `device:${done.deviceId}`, {
		serverId: done.serverId,
		token_hash_prefix: id.slice(0, 12),
		...switches,
		...(password === undefined ? {} : { protected: password !== null })
	});
	return json(done.now);
}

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
