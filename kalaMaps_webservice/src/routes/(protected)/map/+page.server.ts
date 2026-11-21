import type { PageServerLoad } from './$types';
import { listTiers } from '$lib/server/tiers';
import { getEffectiveSetting } from '$lib/server/settings';
import { getLayerConfig } from '$lib/server/storage/kalamapsDb';

export const load: PageServerLoad = async ({ parent }) => {
	// mapDefaults (latitude/longitude/zoom from Traccar) is fetched once in the
	// layout load and passed down — no need to re-fetch here.
	const { user, mapDefaults } = await parent();

	// The tiers the Heatmap overlay picks its block reads from. The Traffic map
	// offers Week (exact hour-of-week) only when the ingest runs heavy: in light
	// mode the API serves the same hour-of-day data for all 7 days.
	// layerConfig: the zoom->detail ranges of the LOD pyramid, for the Passes tool's drive loaders.
	const [tiers, h3Mode, layerConfig] = await Promise.all([
		listTiers(),
		getEffectiveSetting('fuposta.h3_mode'),
		getLayerConfig()
	]);
	return { user, mapDefaults, tiers, h3Mode: h3Mode === 'heavy' ? 'heavy' : 'light', layerConfig };
};
