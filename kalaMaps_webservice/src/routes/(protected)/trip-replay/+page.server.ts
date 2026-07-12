import type { PageServerLoad } from './$types';
import { getLayerConfig } from '$lib/server/storage/kalamapsDb';

export const load: PageServerLoad = async ({ parent }) => {
	const { user, authorizedDevices, mapDefaults } = await parent();
	// Zoom->detail ranges from the live LOD pyramid (km_tiers), mirroring what the
	// map MVT uses. layerName is the per-tier detail label (its snap distance).
	const layerConfig = await getLayerConfig();
	return { user, devices: authorizedDevices ?? [], layerConfig, mapDefaults };
};
