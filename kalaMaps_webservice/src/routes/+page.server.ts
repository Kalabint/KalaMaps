import type { PageServerLoad } from './$types';
import { oidcConfig } from '$lib/config';

export const load: PageServerLoad = async () => {
	return {
		oidcEnabled: oidcConfig.enabled,
		oidcAuthUrl: oidcConfig.authorizationUrl,
		oidcClientId: oidcConfig.clientId,
		oidcRedirectUri: oidcConfig.redirectUri
	};
};
