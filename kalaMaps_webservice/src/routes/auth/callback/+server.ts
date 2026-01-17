import { redirect, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { oidcConfig, traccarConfig } from '$lib/config';

export const GET: RequestHandler = async ({ url, cookies, fetch }) => {
	if (!oidcConfig.enabled) {
		throw error(404, 'OIDC is not enabled');
	}

	const code = url.searchParams.get('code');
	const state = url.searchParams.get('state');
	const storedState = cookies.get('oidc_state');

	console.log('OIDC callback:', { hasCode: !!code, hasState: !!state, hasStoredState: !!storedState });

	if (!code) {
		throw error(400, 'Missing authorization code');
	}

	// Validate state parameter to prevent login CSRF attacks
	if (!state || state !== storedState) {
		cookies.delete('oidc_state', { path: '/' });
		throw error(400, 'Invalid OIDC state - possible CSRF attack');
	}
	
	// Clean up state cookie after successful validation
	cookies.delete('oidc_state', { path: '/' });

	try {
		const credentials = Buffer.from(`${oidcConfig.clientId}:${oidcConfig.clientSecret}`).toString('base64');
		
		// Exchange authorization code for access token
		const tokenResponse = await fetch(oidcConfig.tokenUrl, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/x-www-form-urlencoded',
				'Authorization': `Basic ${credentials}`
			},
			body: new URLSearchParams({
				grant_type: 'authorization_code',
				code: code,
				redirect_uri: oidcConfig.redirectUri,
				client_id: oidcConfig.clientId
			}).toString()
		});

		if (!tokenResponse.ok) {
			const errorText = await tokenResponse.text();
			throw error(401, 'Failed to exchange authorization code for token');
		}

		const tokenData = await tokenResponse.json();
		const accessToken = tokenData.access_token;

		if (!accessToken) {
			throw error(500, 'No access token received');
		}

		// Store the OIDC access token - it will be used as Bearer token for Traccar API calls
		cookies.set('traccar_token', accessToken, {
			path: '/',
			httpOnly: true,
			secure: false, // Set to true only when using HTTPS
			sameSite: 'lax',
			maxAge: 60 * 60 * 24 * 7
		});

		// Check for redirect destination from cookie (set during OIDC start)
		const redirectParam = cookies.get('oidc_redirect');
		const destination = redirectParam || '/map';
		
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
