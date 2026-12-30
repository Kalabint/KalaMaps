import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { hasStatsAccess } from '$lib/shared/statsAccess';
import { getLayerConfig } from '$lib/server/storage/kalamapsDb';

export const load: PageServerLoad = async ({ parent }) => {
	const { user, authorizedDevices, mapDefaults } = await parent();
	// Its endpoints answer 403 without a device grant: back to a tool that works.
	if (!hasStatsAccess(user, authorizedDevices)) throw redirect(303, '/statistics');
	return { user, mapDefaults, layerConfig: await getLayerConfig() };
};
