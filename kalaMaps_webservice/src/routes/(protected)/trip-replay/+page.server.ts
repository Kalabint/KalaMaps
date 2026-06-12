import type { PageServerLoad } from './$types';
import { kalaMapsLayerConfig } from '$lib/server/config';

export const load: PageServerLoad = async ({ parent }) => {
	const { user, authorizedDevices, mapDefaults } = await parent();
	const layerConfig = kalaMapsLayerConfig.map(({ minZoom, maxZoom, layerName }) => ({
		minZoom,
		maxZoom,
		layerName
	}));
	return { user, devices: authorizedDevices ?? [], layerConfig, mapDefaults };
};
