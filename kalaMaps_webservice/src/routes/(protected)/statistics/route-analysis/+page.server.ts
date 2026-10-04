import type { PageServerLoad } from './$types';
import { getLayerConfig } from '$lib/server/storage/kalamapsDb';

export const load: PageServerLoad = async ({ parent }) => {
	const { user, mapDefaults } = await parent();
	return { user, mapDefaults, layerConfig: await getLayerConfig() };
};
