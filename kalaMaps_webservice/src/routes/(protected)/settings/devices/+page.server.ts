import type { RequestEvent } from '@sveltejs/kit';
import { listDevicePolicies, serverNames } from '$lib/server/devices';
import { getEffectiveSetting } from '$lib/server/settings';
import { MOBISTA_ENABLED } from '$lib/server/config';

export const load = async (event: RequestEvent) => {
	const user = event.locals.user!;
	return {
		isAdmin: user.isAdmin,
		mobistaEnabled: MOBISTA_ENABLED,
		devices: await listDevicePolicies(user.isAdmin ? null : user.id),
		serverNames: await serverNames(),
		optInAllowed: {
			h3: (await getEffectiveSetting('fuposta.opt_in_allowed')) === true,
			// gated off; never surface the sidecar lock as "allowed"
			mobista: MOBISTA_ENABLED && (await getEffectiveSetting('mobista.opt_in_allowed')) === true
		}
	};
};
