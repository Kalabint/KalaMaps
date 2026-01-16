import type { PageServerLoad } from './$types';
import { oidcConfig } from '$lib/config';
import { env } from '$env/dynamic/public';

export const load: PageServerLoad = async () => {
	return {
		oidcEnabled: oidcConfig.enabled,
		oidcAuthUrl: oidcConfig.authorizationUrl,
		oidcClientId: oidcConfig.clientId,
		oidcRedirectUri: oidcConfig.redirectUri,
		version: env.PUBLIC_KALAMAPS_VERSION || 'v3.1'
	};
};
