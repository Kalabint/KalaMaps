import type { RequestEvent } from '@sveltejs/kit';
import { verifySession } from '$lib/server/auth';
import { redirect } from '@sveltejs/kit';
import { traccarConfig } from '$lib/config';
import { isPublicRoute, PUBLIC_ROUTES } from '$lib/constants';

/**
 * Root layout server load function
 * Handles authentication for all routes that aren't public
 */
export const load = async (event: RequestEvent) => {
  const { fetch, url } = event;
  
  // Skip authentication for public routes (already handled in hooks.server.ts)
  // This is just a fallback check
  if (isPublicRoute(url.pathname)) {
    return {};
  }

	// For all other routes, verify session
	// Check for OIDC token first, then session cookie
	const traccarToken = event.cookies.get('traccar_token') || null;
	const sessionId = event.cookies.get(traccarConfig.sessionCookie) || null;
	
	// Determine if we're using Bearer token or session cookie
	const isBearerToken = traccarToken && (traccarToken.length > 100 || traccarToken.includes('.'));
	
	const result = isBearerToken
		? await verifySession(null, fetch, traccarToken)
		: await verifySession(sessionId, fetch);

	if (!result.success) {
		throw redirect(303, '/');
	}

	return {
		user: result.data
	};
};
