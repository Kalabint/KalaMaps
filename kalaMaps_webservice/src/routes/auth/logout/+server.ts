import { json, redirect, type RequestHandler } from '@sveltejs/kit';
import { logout, extractJSessionId } from '$lib/server/auth';
import { traccarConfig } from '$lib/config';
import { logger } from '$lib/logger';

export const POST: RequestHandler = async ({ cookies, fetch }) => {
	const rawSessionCookie = cookies.get(traccarConfig.sessionCookie);
	const sessionId = rawSessionCookie ? extractJSessionId(rawSessionCookie) : null;
	logger.debug('Logout Endpoint: Attempting logout for session ID:', { sessionId });

	// Always try to clear the local cookie, regardless of Traccar result
	logger.debug('Logout Endpoint: Clearing local session cookie.');
	try {
		cookies.set(traccarConfig.sessionCookie, '', {
			path: '/',
			httpOnly: true,
			secure: process.env.NODE_ENV === 'production',
			sameSite: 'lax',
			maxAge: 0 // Expire immediately
		});
	} catch (cookieError: any) {
		// Log the error but proceed with redirect, as Traccar logout might still work
		logger.error('Logout Endpoint: Error setting cookie during logout', {
			message: cookieError.message
		});
	}

	let traccarLogoutSuccess = true;
	if (sessionId) {
		try {
			const result = await logout(sessionId, fetch);
			if (!result.success) {
				logger.warn('Logout Endpoint: Traccar logout failed:', { message: result.message });
				traccarLogoutSuccess = false;
			}
		} catch (error: any) {
			logger.error('Logout Endpoint: Error during Traccar logout:', { message: error.message });
			traccarLogoutSuccess = false;
		}
	} else {
		logger.debug('Logout Endpoint: No session ID found in cookies to logout from Traccar.');
	}

	// Redirect to login page after logout
	throw redirect(303, '/');
};
