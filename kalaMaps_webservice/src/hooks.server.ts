import type { Handle } from '@sveltejs/kit';
import { redirect } from '@sveltejs/kit';
import { logger } from '$lib/logger';
import {
	SESSION_COOKIE,
	TRACCAR_TOKEN_COOKIE,
	validateSession
} from '$lib/server/security/session';
import { startDevicePoller } from '$lib/server/devicePoller';

// Background device-freshness poller (keeps km_devices.last_fixtime = the loader's
// catch-up target current). Module load = server startup; no-op after the first call.
startDevicePoller();

/**
 * KalaMaps-owned session middleware.
 * Identity lives in km_users / km_sessions (kalamaps_db) — Traccar is no
 * longer required to authenticate. The traccar_token cookie, when present
 * (OIDC logins), is carried along as a data-plane credential only (WebSocket
 * relay, Traccar map defaults); it grants no identity.
 */

// Public routes that don't require authentication
const PUBLIC_ROUTES = ['/', '/auth/callback', '/auth/logout', '/auth/oidc', '/api/health'];

function isPublicRoute(pathname: string): boolean {
	return PUBLIC_ROUTES.includes(pathname);
}

export const handle: Handle = async ({ event, resolve }) => {
	const { url, cookies } = event;

	if (isPublicRoute(url.pathname)) {
		return resolve(event);
	}

	const sessionToken = cookies.get(SESSION_COOKIE);
	if (!sessionToken) {
		logger.warn('No session found, redirecting to login', { path: url.pathname });
		const redirectUrl = `/?redirect=${encodeURIComponent(url.pathname + url.search)}`;
		throw redirect(303, redirectUrl);
	}

	let user;
	try {
		user = await validateSession(sessionToken);
	} catch (err) {
		logger.error('Session validation error', {
			error: err instanceof Error ? err.message : String(err)
		});
		throw redirect(
			303,
			`/?error=${encodeURIComponent('Authentication is temporarily unavailable')}`
		);
	}

	if (!user) {
		cookies.delete(SESSION_COOKIE, { path: '/' });
		const redirectUrl = `/?redirect=${encodeURIComponent(url.pathname + url.search)}`;
		throw redirect(303, redirectUrl);
	}

	event.locals.user = user;
	event.locals.traccarToken = cookies.get(TRACCAR_TOKEN_COOKIE);

	logger.debug('User authenticated', {
		userId: user.id,
		username: user.username,
		path: url.pathname
	});

	return resolve(event);
};
