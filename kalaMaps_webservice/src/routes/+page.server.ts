import type { PageServerLoad } from './$types';
import { redirect } from '@sveltejs/kit';
import { oidcConfig, getOidcDiscovery, toInternalUrl } from '$lib/config';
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

	// Discover OIDC endpoints — cached after first call
	let discovery: Awaited<ReturnType<typeof getOidcDiscovery>> | null = null;
	try {
		discovery = await getOidcDiscovery();
	} catch {
		// Discovery failed — show config error on login page
	}

	// If user has a token, verify it's valid before redirecting
	if (traccarToken && discovery) {
		try {
			const userInfoUrl = toInternalUrl(discovery.userinfo_endpoint);
			const response = await fetch(userInfoUrl, {
				headers: { 'Authorization': `Bearer ${traccarToken}` }
			});

			if (response.ok) {
				const destination = isValidRedirectPath(redirectPath) ? redirectPath! : '/map';
				throw redirect(303, destination);
			} else {
				cookies.delete('traccar_token', { path: '/' });
			}
		} catch (err: any) {
			if (err?.status >= 300 && err?.status < 400) throw err;
			cookies.delete('traccar_token', { path: '/' });
		}
	}

	return {
		oidcEnabled: oidcConfig.enabled,
		oidcAuthUrl: discovery?.authorization_endpoint ?? '',
		oidcClientId: oidcConfig.clientId,
		oidcRedirectUri: oidcConfig.redirectUri,
		version: env.PUBLIC_KALAMAPS_VERSION || 'v3.1'
	};
};
