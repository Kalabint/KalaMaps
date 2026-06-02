import { redirect, type RequestHandler, type Cookies } from '@sveltejs/kit';
import { logger } from '$lib/logger';

/**
 * OIDC-only logout endpoint
 * Clears the traccar_token cookie and redirects to login page
 */
async function handleLogout({ cookies }: { cookies: Cookies }) {
	logger.debug('Logout: Clearing OIDC token cookie');

	// Clear the OIDC token cookie by setting it with Max-Age=0
	// This sends a Set-Cookie header that tells the browser to delete the cookie
	cookies.set('traccar_token', '', {
		path: '/',
		httpOnly: true,
		secure: process.env.NODE_ENV === 'production',
		sameSite: 'lax',
		maxAge: 0
	});

	// Redirect to login page
	throw redirect(303, '/');
}

export const POST: RequestHandler = handleLogout;
export const GET: RequestHandler = handleLogout;
