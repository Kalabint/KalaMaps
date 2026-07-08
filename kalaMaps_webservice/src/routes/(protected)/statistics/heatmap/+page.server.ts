import type { PageServerLoad } from './$types';
import { getEffectiveSetting } from '$lib/server/settings';

export const load: PageServerLoad = async ({ parent }) => {
	const { user, mapDefaults } = await parent();

	// Week (exact hour-of-week) is heavy-only — in light mode the API silently
	// degrades it to hour-of-day, which renders 7 identical days. The page uses
	// this to offer only the time modes the current ingest mode actually backs.
	const h3Mode = (await getEffectiveSetting('fuposta.h3_mode')) === 'heavy' ? 'heavy' : 'light';

	return {
		user,
		mapDefaults,
		h3Mode
	};
};
