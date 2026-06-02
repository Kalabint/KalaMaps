import { redirect, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { oidcConfig, getOidcDiscovery, toInternalUrl } from '$lib/config';

/**
 * Validates that a redirect path is safe (relative path within the application).
 * Prevents open redirect attacks by rejecting absolute URLs and protocol schemes.
 */
function isValidRedirectPath(path: string | null): boolean {
	if (!path) return false;
	if (!path.startsWith('/')) return false;
	if (path.startsWith('//')) return false;
	if (/^\/[a-zA-Z][a-zA-Z0-9+.-]*:/i.test(path)) return false;
	return true;
}

export const GET: RequestHandler = async ({ url, cookies, fetch }) => {
	if (!oidcConfig.enabled) {
		throw error(404, 'OIDC is not enabled');
	}

	const code = url.searchParams.get('code');
	const state = url.searchParams.get('state');
	const storedState = cookies.get('oidc_state');

	if (!code) {
		throw redirect(
			303,
			'/?error=' + encodeURIComponent('Missing authorization code. Please try logging in again.')
		);
	}

	// Validate state parameter to prevent login CSRF attacks
	if (!state || state !== storedState) {
		cookies.delete('oidc_state', { path: '/' });
		throw redirect(
			303,
			'/?error=' +
				encodeURIComponent(
					'Invalid login session. This may be due to an expired link or security check. Please try logging in again.'
				)
		);
	}

	// Clean up state cookie after successful validation
	cookies.delete('oidc_state', { path: '/' });

	try {
		const credentials = Buffer.from(`${oidcConfig.clientId}:${oidcConfig.clientSecret}`).toString(
			'base64'
		);

		const discovery = await getOidcDiscovery();
		const tokenEndpoint = toInternalUrl(discovery.token_endpoint);

		// Exchange authorization code for access token
		const tokenResponse = await fetch(tokenEndpoint, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/x-www-form-urlencoded',
				Authorization: `Basic ${credentials}`
			},
			body: new URLSearchParams({
				grant_type: 'authorization_code',
				code: code,
				redirect_uri: oidcConfig.redirectUri,
				client_id: oidcConfig.clientId
			}).toString()
		});

		if (!tokenResponse.ok) {
			const status = tokenResponse.status;
			let message = '';

			if (status === 401) {
				message = 'Your login session may have expired. Please try logging in again.';
			} else if (status === 400) {
				message =
					'The authorization code is invalid or has already been used. Please try logging in again.';
			} else if (status >= 500) {
				message =
					'The authentication server is experiencing issues. Please try again in a few moments.';
			} else {
				message = 'An unexpected error occurred. Please try logging in again.';
			}

			// Redirect to login page with error message instead of showing blank error page
			throw redirect(303, `/?error=${encodeURIComponent(message)}`);
		}

		const tokenData = await tokenResponse.json();
		const accessToken = tokenData.access_token;

		if (!accessToken) {
			throw error(
				500,
				'Authentication completed but no access token was received. Please contact support if this persists.'
			);
		}

		// Store the OIDC access token - it will be used as Bearer token for Traccar API calls
		cookies.set('traccar_token', accessToken, {
			path: '/',
			httpOnly: true,
			secure: process.env.NODE_ENV === 'production',
			sameSite: 'lax',
			maxAge: 60 * 60 * 24 * 7
		});

		// Check for redirect destination from cookie (set during OIDC start)
		const redirectParam = cookies.get('oidc_redirect') ?? null;
		const destination = isValidRedirectPath(redirectParam) ? redirectParam! : '/map';

		// Clean up redirect cookie
		if (redirectParam) {
			cookies.delete('oidc_redirect', { path: '/' });
		}

		throw redirect(303, destination);
	} catch (err: any) {
		if (err?.status >= 300 && err?.status < 400 && err?.location) {
			throw err;
		}

		console.error('OIDC callback error:', err);
		throw error(500, 'Authentication failed');
	}
};
