import type { PageServerLoad } from './$types';
import { listTiers } from '$lib/server/tiers';

export const load: PageServerLoad = async ({ parent }) => {
	const { user, mapDefaults } = await parent();
	return { user, mapDefaults, tiers: await listTiers() };
};
