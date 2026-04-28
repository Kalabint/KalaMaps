import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ parent }) => {
	// mapDefaults (latitude/longitude/zoom from Traccar) is fetched once in the
	// layout load and passed down — no need to re-fetch here.
	const { user, mapDefaults } = await parent();

	return {
		user,
		mapDefaults
	};
};
