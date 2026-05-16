import type { PageServerLoad } from './$types';
import { SIM_TABLES, simEngine } from '$lib/server/simEngine';

export const load: PageServerLoad = async ({ parent }) => {
	const { user, authorizedDevices } = await parent();
	return {
		user,
		devices: authorizedDevices ?? [],
		simTables: [...SIM_TABLES],
		initialStatus: simEngine.getStatus()
	};
};
