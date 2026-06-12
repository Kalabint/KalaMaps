import { redirect, error, isRedirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { oidcConfig, traccarConfig, getOidcDiscovery, toInternalUrl } from '$lib/config';
import { logger } from '$lib/logger';
import { SESSION_COOKIE, createSession, sessionCookieOptions } from '$lib/server/security/session';
import { upsertOidcUser, importDevicesForUser } from '$lib/server/users';
import { audit } from '$lib/server/security/audit';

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

		// Fetch the user profile from the OIDC userinfo endpoint
		const userInfoUrl = toInternalUrl(discovery.userinfo_endpoint);
		const userInfoResponse = await fetch(userInfoUrl, {
			headers: { Authorization: `Bearer ${accessToken}` }
		});
		if (!userInfoResponse.ok) {
			throw redirect(
				303,
				'/?error=' + encodeURIComponent('Could not fetch your user profile. Please try again.')
			);
		}
		const profile: { sub: string; name?: string; email?: string } = await userInfoResponse.json();

		// Provision (or refresh) the local account in km_users
		const user = await upsertOidcUser({
			issuer: oidcConfig.issuerUrl,
			sub: profile.sub,
			name: profile.name ?? '',
			email: profile.email ?? ''
		});

		if (user.disabled) {
			throw redirect(303, '/?error=' + encodeURIComponent('This account is disabled.'));
		}

		// Import the user's Traccar devices into km_devices_meta / km_device_access.
		// Best-effort: a failure here must not block the login.
		try {
			const devicesResponse = await fetch(`${traccarConfig.apiUrl}/devices`, {
				headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' }
			});
			if (devicesResponse.ok) {
				const devices: { id: number; name?: string; disabled?: boolean }[] =
					await devicesResponse.json();
				if (Array.isArray(devices)) {
					await importDevicesForUser(
						user.id,
						devices
							.filter((d) => d && typeof d.id === 'number')
							.map((d) => ({
								id: d.id,
								name: d.name ?? `Device ${d.id}`,
								disabled: d.disabled ?? false
							}))
					);
				}
			} else {
				logger.warn('OIDC login: device import failed', { status: devicesResponse.status });
			}
		} catch (importErr) {
			logger.warn('OIDC login: device import error', {
				message: importErr instanceof Error ? importErr.message : String(importErr)
			});
		}

		// KalaMaps session is the identity; the Traccar token is kept as a
		// data-plane credential only (WebSocket relay, Traccar map defaults).
		await audit({ id: user.id, username: `traccar-${profile.sub}` }, 'login', '', {
			provider: 'oidc'
		});
		const sessionToken = await createSession(user.id);
		cookies.set(SESSION_COOKIE, sessionToken, sessionCookieOptions);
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
	} catch (err) {
		if (isRedirect(err)) {
			throw err;
		}

		console.error('OIDC callback error:', err);
		throw error(500, 'Authentication failed');
	}
};
