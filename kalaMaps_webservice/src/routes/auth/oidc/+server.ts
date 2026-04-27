import { redirect, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { oidcConfig, getOidcDiscovery } from '$lib/config';
import { randomUUID } from 'crypto';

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

export const GET: RequestHandler = async ({ url, cookies }) => {
	if (!oidcConfig.enabled) {
		throw error(404, 'OIDC is not enabled');
	}

	const state = randomUUID();
	const discovery = await getOidcDiscovery();
	const authUrl = new URL(discovery.authorization_endpoint);

	authUrl.searchParams.set('client_id', oidcConfig.clientId);
	authUrl.searchParams.set('redirect_uri', oidcConfig.redirectUri);
	authUrl.searchParams.set('response_type', 'code');
	authUrl.searchParams.set('scope', 'openid profile email');
	authUrl.searchParams.set('state', state);

	cookies.set('oidc_state', state, {
		path: '/',
		httpOnly: true,
		secure: process.env.NODE_ENV === 'production',
		sameSite: 'lax',
		maxAge: 60 * 5
	});

	// Preserve redirect parameter through OIDC flow
	const redirectParam = url.searchParams.get('redirect');
	if (isValidRedirectPath(redirectParam)) {
		cookies.set('oidc_redirect', redirectParam!, {
			path: '/',
			httpOnly: true,
			secure: process.env.NODE_ENV === 'production',
			sameSite: 'lax',
			maxAge: 60 * 5
		});
	}

	throw redirect(303, authUrl.toString());
};
