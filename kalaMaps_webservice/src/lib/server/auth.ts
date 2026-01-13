import { redirect } from '@sveltejs/kit';
import type { RequestEvent } from '@sveltejs/kit';
import type { AuthResponse } from '$lib/types';
import { sessionCache } from './sessionCache';
import { logger } from '$lib/logger';
import { traccarConfig } from '$lib/config'; // Import config

// Helper function type for fetch
type FetchFn = typeof fetch;

export function extractJSessionId(cookieHeaderValue: string | null): string | null {
	if (!cookieHeaderValue) return null;
	const decodedValue = decodeURIComponent(cookieHeaderValue);
	// logger.debug('[extractJSessionId] Input (decoded): ', decodedValue); // Keep commented unless debugging cookies

	// Use cookie name from config
	const cookieName = traccarConfig.sessionCookie;
	const regexSimple = new RegExp(`^${cookieName}=([^;]+)`);
	const regexCorrupt = new RegExp(`^${cookieName}=${cookieName}=([^;]+)`);

	let match = decodedValue.match(regexSimple);
	if (match) {
		// logger.debug('[extractJSessionId] Matched Set-Cookie pattern. Value:', match[1]);
		return match[1];
	}
	match = decodedValue.match(regexCorrupt);
	if (match) {
		// logger.debug('[extractJSessionId] Matched corrupted pattern. Value:', match[1]);
		return match[1];
	}
	// Assuming raw value if no specific pattern matched and it's not empty
	if (!decodedValue.includes(';') && decodedValue.trim() !== '') {
		// logger.debug('[extractJSessionId] Assuming raw session ID value:', decodedValue);
		return decodedValue;
	}
	logger.warn('[extractJSessionId] Failed to extract session ID from:', { value: decodedValue });
	return null;
}

/**
 * Verifies user credentials against Traccar API
 */
export async function verifyCredentials(username: string, password: string): Promise<AuthResponse> {
	try {
		const response = await fetch(`${traccarConfig.apiUrl}/session`, {
			// Use config
			method: 'POST',
			headers: {
				'Content-Type': 'application/x-www-form-urlencoded'
			},
			body: `email=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}`
		});

		if (!response.ok) {
			console.warn(
				`Authentication failed for user ${username}: ${response.status} ${response.statusText}`
			);
			return { success: false, message: 'Authentication failed' };
		}

		const data = await response.json();
		const setCookie = response.headers.get('set-cookie');

		if (!setCookie) {
			console.error('No Set-Cookie header found in response');
			return { success: false, message: 'Authentication failed - no session cookie' };
		}

		console.info(`Authentication successful for user ${username}`);
		return {
			success: true,
			data,
			cookies: setCookie,
			message: 'Authentication successful'
		};
	} catch (error) {
		console.error('Error verifying credentials:', error);
		return { success: false, message: 'Server error during authentication' };
	}
}

/**
 * Verifies if a session is valid by checking with Traccar API
 */
export async function verifySession(
	sessionId: string | null,
	fetchFn: FetchFn = fetch, // Add fetchFn with default
	bearerToken: string | null = null
): Promise<AuthResponse> {
	if (!sessionId && !bearerToken) {
		return { success: false, message: 'No session ID or Bearer token provided' };
	}

	// Use different endpoint for Bearer token (OIDC) vs session cookie
	const verifyUrl = bearerToken 
		? `${traccarConfig.apiUrl}/oidc/userinfo`
		: `${traccarConfig.apiUrl}/session`;
	
	const headersToSend: Record<string, string> = {};
	
	// Use Bearer token if available (OIDC), otherwise use session cookie
	if (bearerToken) {
		headersToSend['Authorization'] = `Bearer ${bearerToken}`;
	} else if (sessionId) {
		headersToSend['Cookie'] = `${traccarConfig.sessionCookie}=${sessionId}`;
	}

	try {
		logger.debug('[verifySession] Attempting verification', {
			url: verifyUrl,
			sessionId: sessionId,
			hasBearerToken: !!bearerToken,
			headers: bearerToken ? { Authorization: 'Bearer ***' } : headersToSend
		});

		const response = await fetchFn(verifyUrl, {
			// Use fetchFn
			method: 'GET',
			headers: headersToSend
		});

		logger.debug('[verifySession] Received response from Traccar', {
			url: verifyUrl,
			status: response.status,
			statusText: response.statusText,
			ok: response.ok
		});

		if (!response.ok) {
			logger.warn(`[verifySession] Traccar API request failed`, {
				sessionId,
				status: response.status,
				statusText: response.statusText
			});
			// Try to read body for more info, but don't fail if it's not JSON
			let errorBody = '[Could not read error body]';
			try {
				errorBody = await response.text();
				logger.warn('[verifySession] Error response body', { body: errorBody });
			} catch (e) {
				/* Ignore body read error */
			}
			return {
				success: false,
				message: `Session verification failed: ${response.status} ${response.statusText}`
			};
		}

		const data = await response.json();
		logger.debug('[verifySession] Verification successful', { sessionId });
		return { success: true, data, message: 'Session valid' };
	} catch (error: any) {
		logger.error('verifySession: Error during Traccar API request', {
			sessionId,
			error: error.message
		});
		return { success: false, message: 'Server error during verification' };
	}
}

// Simple function to check if user is authenticated
// Modified to require fetchFn as it's called within RequestEvent context
export async function checkAuth(event: RequestEvent, fetchFn: FetchFn) {
	// Check for OIDC token first, then session cookie
	const bearerToken = event.cookies.get('traccar_token') || null;
	const rawSessionCookie = event.cookies.get(traccarConfig.sessionCookie) || null;
	
	if (!bearerToken && !rawSessionCookie) {
		console.warn('No session ID or Bearer token found in cookies, redirecting to root');
		throw redirect(303, '/');
	}

	// If using Bearer token (OIDC), verify with that
	if (bearerToken) {
		const authResult = await verifySession(null, fetchFn, bearerToken);
		if (!authResult.success) {
			console.warn('checkAuth failed: Bearer token verification failed');
			throw redirect(303, '/');
		}
		return authResult.data;
	}

	// Otherwise use session cookie
	const cleanSessionId = extractJSessionId(rawSessionCookie);
	if (!cleanSessionId) {
		console.warn('checkAuth failed: Could not extract clean session ID');
		throw redirect(303, '/');
	}
	console.log('Checking auth with session ID from cookies:', cleanSessionId);
	console.log('Making request to:', `${traccarConfig.apiUrl}/session`);
	console.log('With cookie header:', `${traccarConfig.sessionCookie}=${cleanSessionId}`);

	const response = await fetchFn(`${traccarConfig.apiUrl}/session`, {
		method: 'GET',
		headers: {
			Cookie: `${traccarConfig.sessionCookie}=${cleanSessionId}` // Use config
		}
		// credentials: 'include' // Not needed/allowed
	});

	if (!response.ok) {
		console.warn(
			`Session verification failed: ${response.status} ${response.statusText}, redirecting to root`
		);
		try {
			const errorData = await response.json();
			console.log('Error response:', errorData);
		} catch (e) {
			/* ignore */
		}
		throw redirect(303, '/');
	}

	return await response.json();
}

/**
 * Handles user login and returns session data
 */
export async function login(username: string, password: string): Promise<AuthResponse> {
	try {
		const response = await fetch(`${traccarConfig.apiUrl}/session`, {
			// Use config
			method: 'POST',
			headers: {
				'Content-Type': 'application/x-www-form-urlencoded'
			},
			body: `email=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}`
		});

		if (!response.ok) {
			console.warn(`Login failed for user ${username}: ${response.status} ${response.statusText}`);
			return {
				success: false,
				message: 'Invalid credentials'
			};
		}

		const data = await response.json();
		const setCookie = response.headers.get('set-cookie');

		if (!setCookie) {
			console.error('No Set-Cookie header found in response');
			return {
				success: false,
				message: 'No session cookie received'
			};
		}

		const sessionId = extractJSessionId(setCookie);
		if (!sessionId) {
			console.error('Failed to extract JSESSIONID from Set-Cookie header');
			return {
				success: false,
				message: 'Failed to extract session ID'
			};
		}

		console.info(`Login successful for user ${username}`);
		return {
			success: true,
			data,
			cookies: setCookie,
			message: 'Login successful'
		};
	} catch (error) {
		console.error('Login error:', error);
		return {
			success: false,
			message: 'Server error during login'
		};
	}
}

/**
 * Handles user logout
 */
export async function logout(
	sessionId: string | null,
	fetchFn: FetchFn = fetch // Add fetchFn with default
): Promise<AuthResponse> {
	if (!sessionId) {
		return {
			success: false,
			message: 'No session ID provided'
		};
	}

	try {
		const response = await fetchFn(`${traccarConfig.apiUrl}/session`, {
			// Use fetchFn and config
			method: 'DELETE',
			headers: {
				Cookie: `${traccarConfig.sessionCookie}=${sessionId}` // Use config
			}
		});

		// Check if Traccar logout was successful (optional, 204 No Content is common)
		if (!response.ok && response.status !== 204) {
			logger.warn('Traccar DELETE /session request failed', { sessionId, status: response.status });
			// Decide if this should be a failure for the user - probably not,
			// as we will clear the cookie anyway. But good to know.
			// return { success: false, message: `Traccar logout failed: ${response.status}` };
		}

		// Clear the session from cache
		sessionCache.delete(sessionId);

		return {
			success: true,
			message: 'Logout successful'
		};
	} catch (error) {
		console.error('Logout error:', error);
		return {
			success: false,
			message: 'Server error during logout'
		};
	}
}

/**
 * Handles login endpoint
 * Use this in /auth/login/+server.ts
 */
export async function handleLoginEndpoint(event: RequestEvent) {
	const data = await event.request.json();
	const { username, password } = data;

	if (!username || !password) {
		return {
			success: false,
			message: 'Username and password are required'
		};
	}

	const result = await login(username, password);
	if (result.success && result.cookies) {
		const sessionId = extractJSessionId(result.cookies);
		if (!sessionId) {
			console.error('Failed to extract session ID from Traccar Set-Cookie header:', result.cookies);
			return { success: false, message: 'Failed to extract session ID from login response' };
		}

		console.log('>>> Value PASSED to event.cookies.set:', sessionId);
		event.cookies.set(traccarConfig.sessionCookie, sessionId, {
			// Use config
			path: '/',
			httpOnly: true,
			secure: true, // Consider making this env dependent (true in production, false in development)
			sameSite: 'none', // Consider changing to 'lax' or 'strict' if appropriate
			maxAge: 60 * 60 * 24 * 7 // 1 week
		});

		const verifyResult = await verifySession(sessionId);
		if (!verifyResult.success) {
			console.error('Session verification failed after login:', verifyResult.message);
			return {
				success: false,
				message: 'Login successful but session verification failed'
			};
		}

		console.log('Session verified successfully after login');

		return {
			success: true,
			data: result.data,
			message: 'Login successful',
			redirect: '/map'
		};
	}

	return result;
}

/**
 * Handles logout endpoint
 * Use this in /auth/logout/+server.ts
 */
export async function handleLogoutEndpoint(event: RequestEvent) {
	const sessionId = event.cookies.get(traccarConfig.sessionCookie) || null; // Use config

	console.log('Logout endpoint: Attempting to logout session:', sessionId);

	let result: AuthResponse;
	if (sessionId) {
		const cleanSessionId = extractJSessionId(sessionId);
		result = await logout(cleanSessionId); // Call Traccar DELETE
	} else {
		result = { success: true, message: 'No active session cookie found to logout.' };
	}

	// Always clear the cookie on the client side
	console.log('Logout endpoint: Clearing JSESSIONID cookie.');
	event.cookies.set(traccarConfig.sessionCookie, '', {
		// Use config
		path: '/',
		httpOnly: true,
		secure: true, // Match the setting policy
		sameSite: 'none', // Match the setting policy
		maxAge: 0 // Expire immediately
	});

	return result;
}
