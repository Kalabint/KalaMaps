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
	const sessionId = event.cookies.get(traccarConfig.sessionCookie) || null;
	const result = await verifySession(sessionId, fetch);

	if (!result.success) {
		throw redirect(303, '/');
	}
  if (!result.success) {
    throw redirect(303, PUBLIC_ROUTES.ROOT);
  }

	return {
		user: result.data
	};
};
