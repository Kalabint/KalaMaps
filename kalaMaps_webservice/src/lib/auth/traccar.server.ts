import { TRACCAR_URL, TRACCAR_SESSION_COOKIE } from '$env/static/private';
import type { AuthResponse, LoginCredentials, TraccarUser, VerifySessionResult } from './types';
import type { Cookies } from '@sveltejs/kit';

// Helper function type for fetch
type FetchFn = typeof fetch;

/**
 * Extracts the session ID from the provided cookie header value.
 * Handles potential variations in formatting.
 * @param cookieHeaderValue The raw 'Set-Cookie' header value or cookie string.
 * @returns The extracted session ID or null if not found.
 */
export function extractSessionId(cookieHeaderValue: string | null | undefined): string | null {
	if (!cookieHeaderValue) return null;

	// Decode in case it's URL-encoded (less common for Set-Cookie but possible)
	const decodedValue = decodeURIComponent(cookieHeaderValue);
	// console.debug('[extractSessionId] Input (decoded): ', decodedValue);

	// Standard Set-Cookie format: JSESSIONID=value; Path=/; HttpOnly
	let match = decodedValue.match(new RegExp(`^${TRACCAR_SESSION_COOKIE}=([^;]+)`));
	if (match) {
		// console.debug('[extractSessionId] Matched Set-Cookie pattern. Value:', match[1]);
		return match[1];
	}

	// Handle potential corruption observed: JSESSIONID=JSESSIONID=value; ...
	match = decodedValue.match(
		new RegExp(`^${TRACCAR_SESSION_COOKIE}=${TRACCAR_SESSION_COOKIE}=([^;]+)`)
	);
	if (match) {
		// console.debug('[extractSessionId] Matched corrupted pattern. Value:', match[1]);
		return match[1];
	}

	// Handle case where only the value is passed (e.g., from event.cookies.get)
	// Check if it looks like a session ID (alphanumeric, possibly with dots/hyphens)
	// and doesn't contain typical cookie attribute separators like ';' or '=' (unless it's the initial one)
	if (
		!decodedValue.includes(';') &&
		!decodedValue.substring(1).includes('=') &&
		decodedValue.trim() !== ''
	) {
		// Basic check if it might be just the ID itself
		// console.debug('[extractSessionId] Assuming raw session ID value:', decodedValue);
		return decodedValue;
	}

	console.warn(
		`[extractSessionId] Failed to extract session ID (${TRACCAR_SESSION_COOKIE}) from:`,
		decodedValue
	);
	return null;
}

/**
 * Verifies user credentials against the Traccar API /session endpoint using POST.
 * @param username User's email/username.
 * @param password User's password.
 * @param fetchFn The fetch function to use (global fetch or event.fetch).
 * @returns AuthResponse containing success status, user data, and Set-Cookie header on success.
 */
export async function verifyCredentials(
	{ username, password }: LoginCredentials,
	fetchFn: FetchFn = fetch // Default to global fetch
): Promise<AuthResponse<TraccarUser>> {
	// Ensure TRACCAR_URL is defined
	if (!TRACCAR_URL) {
		console.error('[Traccar Auth] TRACCAR_URL environment variable is not set.');
		return { success: false, message: 'Server configuration error: Missing API URL.' };
	}
	try {
		// console.debug(`[Traccar Auth] Verifying credentials for ${username} against ${TRACCAR_URL}`);
		const response = await fetchFn(`${TRACCAR_URL}/api/session`, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/x-www-form-urlencoded'
			},
			body: `email=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}`
		});

		if (!response.ok) {
			console.warn(
				`[Traccar Auth] Authentication failed for user ${username}: ${response.status} ${response.statusText}`
			);
			return { success: false, message: `Authentication failed (${response.status})` };
		}

		const data: TraccarUser = await response.json();
		const setCookie = response.headers.get('set-cookie');

		if (!setCookie) {
			console.error('[Traccar Auth] No Set-Cookie header found in Traccar response during login.');
			return { success: false, message: 'Authentication failed - no session cookie received' };
		}

		console.info(`[Traccar Auth] Authentication successful for user ${username}`);
		return {
			success: true,
			data,
			cookies: setCookie, // Pass the raw header
			message: 'Authentication successful'
		};
	} catch (error: any) {
		console.error('[Traccar Auth] Error verifying credentials:', error);
		return { success: false, message: 'Server error during authentication' };
	}
}

/**
 * Verifies an existing Traccar session ID by making a GET request to the /session endpoint.
 * @param sessionId The JSESSIONID value.
 * @param fetchFn The fetch function to use (global fetch or event.fetch).
 * @returns VerifySessionResult containing success status and user data if valid.
 */
export async function verifySession(
	sessionId: string | null | undefined,
	fetchFn: FetchFn = fetch // Default to global fetch
): Promise<VerifySessionResult> {
	// Ensure TRACCAR_URL is defined
	if (!TRACCAR_URL) {
		console.error('[Traccar Auth] TRACCAR_URL environment variable is not set.');
		// Decide if this should return success: false or throw an error
		return { success: false, message: 'Server configuration error: Missing API URL.' };
	}

	const cleanSessionId = extractSessionId(sessionId); // Clean it just in case

	if (!cleanSessionId) {
		// console.warn('[Traccar Auth] Session verification failed: No valid session ID provided or extracted.');
		return {
			success: false,
			message: 'No valid session ID provided.'
		};
	}

	try {
		// console.debug('[Traccar Auth] Verifying session with clean ID:', cleanSessionId);
		const response = await fetchFn(`${TRACCAR_URL}/api/session`, {
			method: 'GET',
			headers: {
				Cookie: `${TRACCAR_SESSION_COOKIE}=${cleanSessionId}`
			}
			// `credentials: 'include'` is not needed/allowed in server-side fetch
		});

		if (!response.ok) {
			// console.warn(`[Traccar Auth] Session verification failed: ${response.status} ${response.statusText}`);
			// It's common for this to fail with 401/404 if the session is invalid, so don't log excessively unless debugging
			if (response.status !== 401 && response.status !== 404) {
				console.warn(
					`[Traccar Auth] Session verification returned unexpected status: ${response.status}`
				);
				try {
					const errorData = await response.text(); // Try text first
					console.warn('[Traccar Auth] Error response body:', errorData);
				} catch (e) {
					/* ignore if body cannot be read */
				}
			}
			return { success: false, message: `Session invalid or expired (${response.status})` };
		}

		const data: TraccarUser = await response.json();
		// console.info('[Traccar Auth] Session verification successful for user:', data.name);
		return { success: true, data, message: 'Session valid' };
	} catch (error: any) {
		console.error('[Traccar Auth] Session verification error:', error);
		return {
			success: false,
			message: 'Server error during session verification'
		};
	}
}

/**
 * Logs out a user from Traccar by invalidating their session.
 * @param sessionId The JSESSIONID value to invalidate.
 * @param fetchFn The fetch function to use (global fetch or event.fetch).
 * @returns AuthResponse indicating success or failure.
 */
export async function logoutFromTraccar(
	sessionId: string | null | undefined,
	fetchFn: FetchFn = fetch // Default to global fetch
): Promise<AuthResponse<null>> {
	// Ensure TRACCAR_URL is defined
	if (!TRACCAR_URL) {
		console.error('[Traccar Auth] TRACCAR_URL environment variable is not set during logout.');
		// Depending on desired behavior, could return success: false or just log
		// For logout, maybe failing silently Traccar-side but still clearing client cookie is okay
		// return { success: false, message: 'Server configuration error: Missing API URL.' };
	}

	const cleanSessionId = extractSessionId(sessionId); // Clean it just in case

	if (!cleanSessionId) {
		// console.warn('[Traccar Auth] Logout skipped: No valid session ID provided.');
		// Consider this a success from the app's perspective if there's no session to log out.
		return {
			success: true, // Or false depending on desired strictness
			message: 'No active session found to logout.'
		};
	}

	try {
		// console.debug('[Traccar Auth] Attempting Traccar logout for session ID:', cleanSessionId);
		// Only attempt fetch if URL is defined
		if (TRACCAR_URL) {
			const response = await fetchFn(`${TRACCAR_URL}/api/session`, {
				method: 'DELETE',
				headers: {
					Cookie: `${TRACCAR_SESSION_COOKIE}=${cleanSessionId}`
				}
			});

			// Traccar DELETE /session might return 204 No Content on success
			if (!response.ok && response.status !== 204) {
				console.warn(
					`[Traccar Auth] Traccar logout failed: ${response.status} ${response.statusText}`
				);
				// Don't necessarily treat this as a hard failure for the user,
				// as we will clear the cookie anyway. But log it.
				return {
					success: false, // Indicate Traccar communication failed
					message: `Traccar logout failed (${response.status})`
				};
			}
		} else {
			console.warn('[Traccar Auth] Logout from Traccar skipped as TRACCAR_URL is not set.');
		}

		console.info(
			'[Traccar Auth] Traccar logout successful (or session already invalid/URL not set).'
		);
		return {
			success: true,
			message: 'Logout successful'
		};
	} catch (error: any) {
		console.error('[Traccar Auth] Logout error:', error);
		return {
			success: false,
			message: 'Server error during logout'
		};
	}
}
