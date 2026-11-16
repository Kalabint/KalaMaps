import type { PageServerLoad } from './$types';
import { error } from '@sveltejs/kit';
import { SIM_TABLES, simEngine, isDevSimEnabled } from '$lib/server/simEngine';

export const load: PageServerLoad = async ({ parent }) => {
	if (!isDevSimEnabled()) throw error(403, 'dev mode required');
	const { user, authorizedDevices, serverNames } = await parent();
	return {
		user,
		devices: authorizedDevices ?? [],
		serverNames,
		simTables: [...SIM_TABLES],
		initialStatus: simEngine.getStatus()
	};
};
