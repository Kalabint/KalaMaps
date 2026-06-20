import type { PageServerLoad } from './$types';
import { getTiers } from '$lib/server/storage/kalamapsDb';

export const load: PageServerLoad = async ({ parent }) => {
	const { user, authorizedDevices, mapDefaults } = await parent();
	// Zoom->detail ranges from the live LOD pyramid (km_tiers), mirroring what the
	// map MVT uses. layerName is the per-tier detail label (its snap distance).
	const tiers = await getTiers();
	const layerConfig = tiers.map((t, i) => ({
		minZoom: t.min_zoom,
		maxZoom: i + 1 < tiers.length ? tiers[i + 1].min_zoom : 24,
		layerName: `${t.distance_m}m`
	}));
	return { user, devices: authorizedDevices ?? [], layerConfig, mapDefaults };
};
