import { json, error, type RequestEvent } from '@sveltejs/kit';
import { logger } from '$lib/logger';
import { audit } from '$lib/server/security/audit';
import { changeOwnPassword } from '$lib/server/security/ownPassword';
import { clientKey } from '$lib/server/security/requestIdentity';
import { SESSION_COOKIE } from '$lib/server/security/session';

/**
 * The session user's OWN password: the id comes from the session, never from the
 * request. Whether the change is allowed is decided from the account's row, not
 * from anything the browser sends.
 */
export async function PUT(event: RequestEvent) {
	const user = event.locals.user!;
	const body = (await event.request.json().catch(() => null)) as Record<string, unknown> | null;
	if (!body || typeof body !== 'object') throw error(400, 'Body must be a JSON object');
	const current = typeof body.currentPassword === 'string' ? body.currentPassword : '';
	const next = typeof body.newPassword === 'string' ? body.newPassword : '';

	const result = await changeOwnPassword(
		user.id,
		event.cookies.get(SESSION_COOKIE) ?? '',
		current,
		next,
		clientKey(event)
	);
	if (!result.ok) {
		logger.warn('Own password change refused', { userId: user.id, status: result.status });
		return json({ message: result.message }, { status: result.status });
	}

	logger.info('Own password changed', { userId: user.id, endedSessions: result.endedSessions });
	await audit(user, 'password-change', `user:${user.id}`, {
		endedSessions: result.endedSessions
	});
	return json({ ok: true, endedSessions: result.endedSessions });
}
