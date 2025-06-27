import { verifySession } from '$lib/server/auth';
import { TRACCAR_SESSION_COOKIE } from '$env/static/private';
import { redirect, type Handle, error as skError } from '@sveltejs/kit';
import type { UserSessionData } from '$lib/auth/types';
import { isPublicRoute, PUBLIC_ROUTE_PATHS } from '$lib/constants';

// Define path prefixes for public assets
const PUBLIC_PREFIXES = [
  '/images/',
  '/favicon.png'
] as const;

// --- SvelteKit Handle Hook ---
/**
 * Basic hook. Authentication/Authorization for specific route groups
 * should be handled by layout.server.ts files within those groups.
 */
export const handle: Handle = async ({ event, resolve }) => {
	const pathname = event.url.pathname;
	const { fetch } = event; // Destructure fetch

	// Check if the route is explicitly public or starts with a public prefix
	const isRoutePublic =
		isPublicRoute(pathname) || 
		PUBLIC_PREFIXES.some(prefix => pathname.startsWith(prefix));

	// Allow access to public routes without session check
	if (isRoutePublic) {
		return resolve(event);
	}

	// For all other routes, verify the session
	const sessionId = event.cookies.get(TRACCAR_SESSION_COOKIE);

	if (!sessionId) {
		// console.debug(`Hooks: No session cookie (${TRACCAR_SESSION_COOKIE}) found for protected route ${pathname}, redirecting to root.`);
		throw redirect(303, '/'); // Use 303 for GET requests following POST redirect logic
	}

	try {
		const result = await verifySession(sessionId, fetch);

		if (!result.success || !result.data) {
			event.cookies.set(TRACCAR_SESSION_COOKIE, '', {
				path: '/',
				maxAge: 0
			});
			throw redirect(303, '/');
		}

		event.locals.user = result.data as UserSessionData;

	} catch (error: any) {
		if (error?.status >= 300 && error?.status < 400 && error?.location) {
			throw error; // Re-throw redirects
		}

		console.error(`Hooks: Error verifying session for path ${pathname}:`, error);
		throw skError(500, 'Session verification failed');
	}

	// Proceed with resolving the request for authenticated users
	return resolve(event);
}; 