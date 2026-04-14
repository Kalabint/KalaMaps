import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ parent }) => {
	const { user, authorizedDevices } = await parent();
	return { user, devices: authorizedDevices ?? [] };
};
