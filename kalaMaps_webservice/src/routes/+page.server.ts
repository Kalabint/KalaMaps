import type { PageServerLoad } from './$types';
import { redirect } from '@sveltejs/kit';
import { oidcConfig } from '$lib/config';
import { env } from '$env/dynamic/public';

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
				const destination = isValidRedirectPath(redirectPath) ? redirectPath! : '/map';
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
