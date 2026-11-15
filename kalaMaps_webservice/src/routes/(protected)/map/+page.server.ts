import type { PageServerLoad } from './$types';
import { listTiers } from '$lib/server/tiers';

export const load: PageServerLoad = async ({ parent }) => {
	// mapDefaults (latitude/longitude/zoom from Traccar) is fetched once in the
	// layout load and passed down — no need to re-fetch here.
	const { user, mapDefaults } = await parent();

	// The tiers the Heatmap overlay picks its block reads from.
	return { user, mapDefaults, tiers: await listTiers() };
};
