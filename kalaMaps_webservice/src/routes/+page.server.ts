import type { PageServerLoad } from './$types';
import { redirect } from '@sveltejs/kit';
import { oidcConfig } from '$lib/config';
import { env } from '$env/dynamic/public';

export const load: PageServerLoad = async ({ cookies, url, fetch }) => {
	const traccarToken = cookies.get('traccar_token');
	const redirectPath = url.searchParams.get('redirect');
	
	// If user has a token, verify it's valid before redirecting
	if (traccarToken) {
		try {
			// Verify token with Traccar's userinfo endpoint
			const response = await fetch(oidcConfig.userInfoUrl, {
				headers: {
					'Authorization': `Bearer ${traccarToken}`
				}
			});
			
			if (response.ok) {
				// Token is valid, redirect to destination
				const destination = redirectPath || '/map';
				throw redirect(303, destination);
			} else {
				// Token is invalid, clear it
				cookies.delete('traccar_token', { path: '/' });
			}
		} catch (err: any) {
			// Re-throw redirects
			if (err?.status >= 300 && err?.status < 400) {
				throw err;
			}
			// Error verifying token, clear it
			cookies.delete('traccar_token', { path: '/' });
		}
	}
	
	return {
		oidcEnabled: oidcConfig.enabled,
		oidcAuthUrl: oidcConfig.authorizationUrl,
		oidcClientId: oidcConfig.clientId,
		oidcRedirectUri: oidcConfig.redirectUri,
		version: env.PUBLIC_KALAMAPS_VERSION || 'v3.1'
	};
};
