import type { RequestEvent } from '@sveltejs/kit';
import { listDevicePolicies } from '$lib/server/devices';
import { getEffectiveSetting } from '$lib/server/settings';

export const load = async (event: RequestEvent) => {
	const user = event.locals.user!;
	return {
		isAdmin: user.isAdmin,
		devices: await listDevicePolicies(user.isAdmin ? null : user.id),
		optInAllowed: {
			h3: (await getEffectiveSetting('fuposta.opt_in_allowed')) === true,
			mobista: (await getEffectiveSetting('mobista.opt_in_allowed')) === true
		}
	};
};
