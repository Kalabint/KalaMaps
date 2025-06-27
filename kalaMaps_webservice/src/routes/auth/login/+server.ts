import { json, error as skError, redirect } from '@sveltejs/kit';
import { verifyCredentials, extractSessionId } from '$lib/auth/traccar.server';
import { TRACCAR_SESSION_COOKIE } from '$env/static/private';
import type { RequestHandler } from './$types';
import type { LoginCredentials } from '$lib/auth/types';

export const POST: RequestHandler = async ({ request, cookies, fetch }) => {
	let credentials: LoginCredentials;

	try {
		credentials = await request.json();
		if (!credentials.username || !credentials.password) {
			return json(
				{ success: false, message: 'Username and password are required' },
				{ status: 400 }
			);
		}
		if (typeof credentials.username !== 'string' || typeof credentials.password !== 'string') {
			return json({ success: false, message: 'Invalid credential format' }, { status: 400 });
		}
	} catch (e) {
		return json({ success: false, message: 'Invalid request body' }, { status: 400 });
	}

	try {
		const result = await verifyCredentials(credentials, fetch);

		if (result.success && result.cookies && result.data) {
			console.log('Login Endpoint: Raw Set-Cookie header from Traccar:', result.cookies); // Log the raw cookie string
			const sessionId = extractSessionId(result.cookies); // Extract from Set-Cookie header
			console.log('Login Endpoint: Extracted Session ID:', sessionId); // Log extracted ID
			console.log('Login Endpoint: Cookie Name:', TRACCAR_SESSION_COOKIE); // Log cookie name

			if (!sessionId) {
				console.error(
					'Login Endpoint: Failed to extract session ID from Traccar Set-Cookie header:',
					result.cookies
				);
				// Don't expose internal error details directly
				throw skError(500, 'Login failed due to session processing error.');
			}

			// console.debug('Login Endpoint: Setting session cookie with ID:', sessionId);
			console.log(
				`Login Endpoint: Attempting to set cookie: Name='${TRACCAR_SESSION_COOKIE}', Value='${sessionId}'`
			); // Log before set
			cookies.set(TRACCAR_SESSION_COOKIE, sessionId, {
				path: '/',
				httpOnly: true,
				secure: process.env.NODE_ENV === 'production', // Use secure cookies in production
				sameSite: 'lax', // Lax is generally recommended for session cookies
				maxAge: 60 * 60 * 24 * 7 // 1 week (adjust as needed)
			});

			// Instead of returning JSON, redirect upon successful login
			// The client-side form submission should handle the redirect based on the response status (e.g., using enhance)
			// Or, if this is an API endpoint called via fetch, the client handles the redirect.
			// If this endpoint is used via form action, SvelteKit handles the redirect automatically on 303.
			// We choose redirect here assuming form action usage or client-side fetch handling.
			throw redirect(303, '/map'); // Redirect to the map page after login
		} else {
			// Login failed at Traccar
			return json(
				{ success: false, message: result.message || 'Invalid credentials' },
				{ status: 401 }
			);
		}
	} catch (error: any) {
		// Handle potential redirects thrown by `redirect()`
		if (error?.status >= 300 && error?.status < 400 && error?.location) {
			throw error; // Re-throw redirects to let SvelteKit handle them
		}

		console.error('Login endpoint server error:', error);
		// Avoid leaking internal error details
		throw skError(500, 'An unexpected server error occurred during login.');
	}
};
