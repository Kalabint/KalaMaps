import { redirect, type RequestHandler, type RequestEvent } from '@sveltejs/kit';
import { logger } from '$lib/logger';
import {
	cookieOptions,
	endSessions,
	ownSessionCookie,
	sessionCookies
} from '$lib/server/security/session';
import { clearBrowserPrefs } from '$lib/server/sharedPrefs';
import { audit } from '$lib/server/security/audit';

/**
 * Logout endpoint: ends this instance's session and clears its cookie. A cookie whose
 * session this database does not hold is another KalaMaps's and stays.
 */
async function handleLogout(event: RequestEvent): Promise<never> {
	const { cookies } = event;
	const candidates = sessionCookies(event);
	const names = new Set([ownSessionCookie(event)]);
	try {
		const ended = await endSessions(candidates.map((c) => c.value));
		for (const c of candidates) if (ended.some((e) => e.token === c.value)) names.add(c.name);
		for (const [id, username] of new Map(ended.map((e) => [e.userId, e.username]))) {
			await audit({ id, username }, 'logout');
		}
	} catch (err) {
		logger.warn('Logout: failed to destroy session row', {
			message: err instanceof Error ? err.message : String(err)
		});
	}

	logger.debug('Logout: clearing session cookie');
	for (const name of names) cookies.set(name, '', cookieOptions(event, { maxAge: 0 }));
	clearBrowserPrefs(event);

	throw redirect(303, '/');
}

export const POST: RequestHandler = handleLogout;
