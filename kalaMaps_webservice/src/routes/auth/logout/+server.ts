import { redirect, type RequestHandler, type Cookies } from '@sveltejs/kit';
import { logger } from '$lib/logger';
import {
	SESSION_COOKIE,
	TRACCAR_TOKEN_COOKIE,
	destroySession,
	validateSession
} from '$lib/server/security/session';
import { audit } from '$lib/server/security/audit';

/**
 * Logout endpoint: destroys the KalaMaps session and clears both the session
 * cookie and the (OIDC-only) traccar_token data-plane cookie.
 */
async function handleLogout({ cookies }: { cookies: Cookies }): Promise<never> {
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

	logger.debug('Logout: clearing session cookies');
	for (const name of [SESSION_COOKIE, TRACCAR_TOKEN_COOKIE]) {
		cookies.set(name, '', {
			path: '/',
			httpOnly: true,
			secure: process.env.NODE_ENV === 'production',
			sameSite: 'lax',
			maxAge: 0
		});
	}

	throw redirect(303, '/');
}

export const POST: RequestHandler = handleLogout;
export const GET: RequestHandler = handleLogout;
