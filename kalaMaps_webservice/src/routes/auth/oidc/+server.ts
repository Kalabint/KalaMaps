import { redirect, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { oidcConfig } from '$lib/config';
import { randomUUID } from 'crypto';

export const GET: RequestHandler = async ({ url, cookies }) => {
	if (!oidcConfig.enabled) {
		throw error(404, 'OIDC is not enabled');
	}

	const state = randomUUID();
	const authUrl = new URL(oidcConfig.authorizationUrl);

	authUrl.searchParams.set('client_id', oidcConfig.clientId);
	authUrl.searchParams.set('redirect_uri', oidcConfig.redirectUri);
	authUrl.searchParams.set('response_type', 'code');
	authUrl.searchParams.set('scope', 'openid profile email');
	authUrl.searchParams.set('state', state);

	cookies.set('oidc_state', state, {
		path: '/',
		httpOnly: true,
		secure: process.env.NODE_ENV !== 'development',
		sameSite: 'lax',
		maxAge: 60 * 5
	});

	// Preserve redirect parameter through OIDC flow
	const redirectParam = url.searchParams.get('redirect');
	if (redirectParam) {
		cookies.set('oidc_redirect', redirectParam, {
			path: '/',
			httpOnly: true,
			secure: process.env.NODE_ENV !== 'development',
			sameSite: 'lax',
			maxAge: 60 * 5
		});
	}

	throw redirect(303, authUrl.toString());
};
