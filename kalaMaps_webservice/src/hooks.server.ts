import { verifySession } from '$lib/server/auth';
import { TRACCAR_SESSION_COOKIE } from '$env/static/private';
import { redirect, type Handle, error as skError } from '@sveltejs/kit';
import type { UserSessionData } from '$lib/auth/types';

// Define routes that do NOT require authentication
const PUBLIC_ROUTES: string[] = [
	'/', // Root/Login page
	'/auth/login', // Login action endpoint
	'/auth/logout', // Logout action endpoint
	'/auth/session' // Session check API endpoint
	// Add any other public routes like /about, /privacy-policy, etc.
];

// Define prefixes for routes that should be treated as public (e.g., static assets)
const PUBLIC_PREFIXES: string[] = [
	'/images/', // Example: Public images
	'/favicon.png'
];

/**
 * Basic hook. Authentication/Authorization for specific route groups
 * should be handled by layout.server.ts files within those groups.
 */
export const handle: Handle = async ({ event, resolve }) => {
	const pathname = event.url.pathname;
	const { fetch } = event; // Destructure fetch

	// Check if the route is explicitly public or starts with a public prefix
	const isPublicRoute =
		PUBLIC_ROUTES.includes(pathname) || PUBLIC_PREFIXES.some((prefix) => pathname.startsWith(prefix));

	// Allow access to public routes without session check
	if (isPublicRoute) {
		return resolve(event);
	}

	// For all other routes, verify the session
	const sessionId = event.cookies.get(TRACCAR_SESSION_COOKIE);

	if (!sessionId) {
		// console.debug(`Hooks: No session cookie (${TRACCAR_SESSION_COOKIE}) found for protected route ${pathname}, redirecting to root.`);
		throw redirect(303, '/'); // Use 303 for GET requests following POST redirect logic
	}

	try {
		// console.debug(`Hooks: Verifying session in hooks.server.ts with ID: ${sessionId}`);
		const result = await verifySession(sessionId, fetch);

		if (!result.success || !result.data) {
			// console.debug(`Hooks: Session verification failed for ${pathname}, clearing cookie and redirecting to root. Reason: ${result.message}`);
			// Clear the invalid/expired cookie
			event.cookies.set(TRACCAR_SESSION_COOKIE, '', {
				path: '/',
				maxAge: 0
			});
			throw redirect(303, '/');
		}

		// Session is valid, store user data in locals for access in server routes/layouts
		event.locals.user = result.data as UserSessionData; // Cast to specific session type if needed
		// console.debug(`Hooks: Session verified successfully for user ${result.data.name} accessing ${pathname}`);

	} catch (error: any) {
		// Handle potential redirects thrown by `verifySession` or `redirect` itself
		if (error?.status >= 300 && error?.status < 400 && error?.location) {
			throw error; // Re-throw redirects
		}

		console.error(`Hooks: Error verifying session for path ${pathname}:`, error);
		// Throw a generic server error if verification fails unexpectedly
		throw skError(500, 'Session verification failed');
	}

	// Proceed with resolving the request for authenticated users
	return resolve(event);
}; 