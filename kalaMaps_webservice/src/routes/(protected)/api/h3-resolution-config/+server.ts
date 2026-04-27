import type { RequestHandler } from '@sveltejs/kit';
import { RESOLUTION_BREAKPOINTS } from '$lib/server/h3Resolution';

/**
 * GET /api/h3-resolution-config
 *
 * Returns the resolution breakpoints array so the frontend can derive the same
 * snap-zoom logic without hardcoding values that would drift from the server.
 * Protected by the (protected) layout — requires a valid session.
 */
export const GET: RequestHandler = () => {
	return new Response(JSON.stringify(RESOLUTION_BREAKPOINTS), {
		headers: {
			'Content-Type': 'application/json',
			'Cache-Control': 'public, max-age=3600'
		}
	});
};
