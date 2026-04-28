import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ parent }) => {
	const { user, mapDefaults } = await parent();

	return {
		user,
		mapDefaults
	};
};
