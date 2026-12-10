import { isValidRedirectPath } from '$lib/server/security/redirect';
import { redirect, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getOidcDiscovery } from '$lib/server/config';
import { resolveOidcConfig } from '$lib/server/connections';
import { randomUUID } from 'crypto';

export const GET: RequestHandler = async ({ url, cookies }) => {
	const oidc = await resolveOidcConfig();
	if (!oidc.enabled) {
		throw error(404, 'OIDC is not enabled');
	}

	const state = randomUUID();
	const discovery = await getOidcDiscovery(oidc.internalBase, oidc.issuer);
	const authUrl = new URL(discovery.authorization_endpoint);

	authUrl.searchParams.set('client_id', oidc.clientId);
	authUrl.searchParams.set('redirect_uri', oidc.redirectUri);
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
