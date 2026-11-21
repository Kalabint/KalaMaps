import type { PageServerLoad } from './$types';
import { getLayerConfig } from '$lib/server/storage/kalamapsDb';

export const load: PageServerLoad = async ({ parent }) => {
	const { user, authorizedDevices, serverNames, mapDefaults } = await parent();
	// Zoom->detail ranges of the LOD pyramid, as trip-replay's loader needs them.
	const layerConfig = await getLayerConfig();
	return { user, devices: authorizedDevices ?? [], serverNames, layerConfig, mapDefaults };
};
