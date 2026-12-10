import { redirect, type RequestHandler, type RequestEvent } from '@sveltejs/kit';
import { logger } from '$lib/logger';
import {
	SESSION_COOKIE,
	cookieOptions,
	destroySession,
	validateSession
} from '$lib/server/security/session';
import { audit } from '$lib/server/security/audit';

/**
 * Logout endpoint: destroys the KalaMaps session and clears the session cookie.
 */
async function handleLogout(event: RequestEvent): Promise<never> {
	const { cookies } = event;
	const sessionToken = cookies.get(SESSION_COOKIE);
	if (sessionToken) {
		try {
			const user = await validateSession(sessionToken);
			await destroySession(sessionToken);
			if (user) {
				await audit({ id: user.id, username: user.username }, 'logout');
			}
		} catch (err) {
			logger.warn('Logout: failed to destroy session row', {
				message: err instanceof Error ? err.message : String(err)
			});
		}
	}

	logger.debug('Logout: clearing session cookie');
	cookies.set(SESSION_COOKIE, '', cookieOptions(event, { maxAge: 0 }));

	throw redirect(303, '/');
}

export const POST: RequestHandler = handleLogout;
