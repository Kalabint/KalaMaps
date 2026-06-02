import type { Handle } from '@sveltejs/kit';
import { redirect, isRedirect } from '@sveltejs/kit';
import { getOidcDiscovery, toInternalUrl } from '$lib/config';
import { logger } from '$lib/logger';
import { sessionCache } from '$lib/server/sessionCache';
import type { SessionUser } from '$lib/types';

/**
 * Consolidated OIDC-only authentication middleware
 * - All authentication goes through Traccar OIDC
 * - Single source of truth for user identity
 * - User data stored in event.locals for all routes
 */

// Public routes that don't require authentication
const PUBLIC_ROUTES = ['/', '/auth/callback', '/auth/logout', '/auth/oidc', '/api/health'];

function isPublicRoute(pathname: string): boolean {
	return PUBLIC_ROUTES.includes(pathname);
}

export const handle: Handle = async ({ event, resolve }) => {
	const { url, cookies, fetch: serverFetch } = event;

	// Skip auth for public routes
	if (isPublicRoute(url.pathname)) {
		return resolve(event);
	}

	// Check for OIDC token (only authentication method)
	const traccarToken = cookies.get('traccar_token');

	if (!traccarToken) {
		logger.warn('No OIDC token found, redirecting to login', { path: url.pathname });
		// Preserve full path and URL parameters when redirecting to login
		const redirectUrl = `/?redirect=${encodeURIComponent(url.pathname + url.search)}`;
		throw redirect(303, redirectUrl);
	}

	// Check cache for user session
	const { data: cachedData, needsUserRefresh } = sessionCache.get(traccarToken);

	if (cachedData?.user && !needsUserRefresh) {
		// Cache hit - use cached user data
		event.locals.user = cachedData.user;
		event.locals.traccarToken = traccarToken;

		logger.debug('User authenticated via cache', {
			userId: cachedData.user.sub,
			name: cachedData.user.name,
			path: url.pathname
		});

		return resolve(event);
	}

	// Cache miss or refresh needed - verify token with Traccar OIDC userinfo endpoint
	try {
		const discovery = await getOidcDiscovery();
		const userInfoUrl = toInternalUrl(discovery.userinfo_endpoint);
		const response = await serverFetch(userInfoUrl, {
			headers: {
				Authorization: `Bearer ${traccarToken}`
			}
		});

		if (!response.ok) {
			logger.warn('OIDC token verification failed', {
				status: response.status,
				path: url.pathname
			});
			// Clear invalid token and cache
			cookies.delete('traccar_token', { path: '/' });
			sessionCache.delete(traccarToken);
			// Preserve full path and URL parameters when redirecting to login
			const redirectUrl = `/?redirect=${encodeURIComponent(url.pathname + url.search)}`;
			throw redirect(303, redirectUrl);
		}

		const userData: SessionUser = await response.json();

		sessionCache.set(traccarToken, { user: userData });

		// Store user in event.locals for all routes to access
		event.locals.user = userData;
		event.locals.traccarToken = traccarToken;

		logger.debug('User authenticated via OIDC and cached', {
			userId: userData.sub,
			name: userData.name,
			path: url.pathname
		});
	} catch (err) {
		if (isRedirect(err)) {
			throw err; // Re-throw redirects
		}
		logger.error('Auth middleware error', {
			error: err instanceof Error ? err.message : String(err)
		});
		cookies.delete('traccar_token', { path: '/' });
		sessionCache.delete(traccarToken);
		// Preserve full path and URL parameters when redirecting to login
		const redirectUrl = `/?redirect=${encodeURIComponent(url.pathname + url.search)}`;
		throw redirect(303, redirectUrl);
	}

	return resolve(event);
};
