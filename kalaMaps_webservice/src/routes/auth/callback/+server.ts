import { isValidRedirectPath } from '$lib/server/security/redirect';
import { redirect, error, isRedirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { traccarConfig, getOidcDiscovery, toInternalUrl } from '$lib/server/config';
import { resolveOidcConfig } from '$lib/server/connections';
import { logger } from '$lib/logger';
import {
	SESSION_COOKIE,
	createSession,
	cookieOptions,
	sessionCookieOptions
} from '$lib/server/security/session';
import { upsertOidcUser } from '$lib/server/users';
import { getEffectiveSetting } from '$lib/server/settings';
import { importDevicesForUser } from '$lib/server/devices';
import { setUserPrefs } from '$lib/server/userPrefs';
import { prefsFromTraccarUser } from '$lib/userPrefs';
import { audit } from '$lib/server/security/audit';

export const GET: RequestHandler = async (event) => {
	const { url, cookies, fetch } = event;
	const oidc = await resolveOidcConfig();
	if (!oidc.enabled) {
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
		cookies.delete('oidc_state', cookieOptions(event));
		throw redirect(
			303,
			'/?error=' +
				encodeURIComponent(
					'Invalid login session. This may be due to an expired link or security check. Please try logging in again.'
				)
		);
	}

	// Clean up state cookie after successful validation
	cookies.delete('oidc_state', cookieOptions(event));

	try {
		const credentials = Buffer.from(`${oidc.clientId}:${oidc.clientSecret}`).toString('base64');

		const discovery = await getOidcDiscovery(oidc.internalBase, oidc.issuer);
		const tokenEndpoint = toInternalUrl(discovery.token_endpoint, oidc.issuer, oidc.internalBase);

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
				redirect_uri: oidc.redirectUri,
				client_id: oidc.clientId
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
		const userInfoUrl = toInternalUrl(discovery.userinfo_endpoint, oidc.issuer, oidc.internalBase);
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
		const autoEnable = (await getEffectiveSetting('webservice.oidc_auto_enable')) === true;
		const user = await upsertOidcUser(
			{
				issuer: oidc.issuer,
				sub: profile.sub,
				name: profile.name ?? '',
				email: profile.email ?? ''
			},
			autoEnable
		);

		if (user.created) {
			await audit(
				{ id: user.id, username: `traccar-${profile.sub}` },
				'oidc-provision',
				`user:${user.id}`,
				{
					pending: user.disabled
				}
			);
		}

		if (user.disabled || user.expired) {
			throw redirect(
				303,
				'/?error=' +
					encodeURIComponent(
						'This account is disabled, expired or awaiting administrator approval.'
					)
			);
		}

		// Import the user's Traccar devices into km_devices / km_device_access,
		// from and under the login-provenance connection: the IdP row's REST base
		// and server_id (env fallback keeps the transitional 'traccar' identity).
		// Best-effort: a failure here must not block the login.
		const restApiBase = oidc.restApiBase ?? traccarConfig.apiUrl;
		try {
			const serverId = oidc.serverId ?? 'traccar';
			const devicesResponse = await fetch(`${restApiBase}/devices`, {
				headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' }
			});
			if (devicesResponse.ok) {
				const devices: { id: number; name?: string; lastUpdate?: string | null }[] =
					await devicesResponse.json();
				if (Array.isArray(devices)) {
					await importDevicesForUser(
						serverId,
						user.id,
						devices
							.filter((d) => d && typeof d.id === 'number')
							.map((d) => ({
								id: d.id,
								name: d.name ?? `Device ${d.id}`,
								lastUpdate: d.lastUpdate ?? null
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

		// Prefs from the user's Traccar record (userinfo carries only sub/name/email).
		// Best-effort, like the device import.
		try {
			const userResponse = await fetch(`${restApiBase}/users/${profile.sub}`, {
				headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' }
			});
			if (userResponse.ok) {
				await setUserPrefs(user.id, prefsFromTraccarUser(await userResponse.json()));
			} else {
				logger.warn('OIDC login: prefs sync failed', { status: userResponse.status });
			}
		} catch (prefsErr) {
			logger.warn('OIDC login: prefs sync error', {
				message: prefsErr instanceof Error ? prefsErr.message : String(prefsErr)
			});
		}

		// The KalaMaps session is the sole identity. The Traccar access token is used
		// here only to import the user's devices and prefs (above) and is then
		// discarded; the live WS relay authenticates upstream with the connection's
		// service token and filters the feed km-side, so no per-user Traccar
		// credential is persisted.
		const sessionToken = await createSession(user.id);
		if (!sessionToken) {
			// disabled or expired between the check above and now
			throw redirect(
				303,
				'/?error=' +
					encodeURIComponent(
						'This account is disabled, expired or awaiting administrator approval.'
					)
			);
		}
		// only a login that got a session is audited as one
		await audit({ id: user.id, username: `traccar-${profile.sub}` }, 'login', '', {
			provider: 'oidc'
		});
		cookies.set(SESSION_COOKIE, sessionToken, sessionCookieOptions(event));

		// Check for redirect destination from cookie (set during OIDC start)
		const redirectParam = cookies.get('oidc_redirect') ?? null;
		const destination = isValidRedirectPath(redirectParam) ? redirectParam! : '/map';

		// Clean up redirect cookie
		if (redirectParam) {
			cookies.delete('oidc_redirect', cookieOptions(event));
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
