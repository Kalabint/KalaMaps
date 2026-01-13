import { redirect, type RequestHandler } from '@sveltejs/kit';
import { logger } from '$lib/logger';

/**
 * OIDC-only logout endpoint
 * Clears the traccar_token cookie and redirects to login page
 */
async function handleLogout({ cookies }: { cookies: any }) {
	logger.debug('Logout: Clearing OIDC token cookie');

	// Clear the OIDC token cookie by setting it to empty with Max-Age=0
	cookies.set('traccar_token', '', {
		path: '/',
		httpOnly: true,
		secure: false,
		sameSite: 'lax',
		maxAge: 0
	});

	// Redirect to login page
	throw redirect(303, '/');
}

export const POST: RequestHandler = handleLogout;
export const GET: RequestHandler = handleLogout;
