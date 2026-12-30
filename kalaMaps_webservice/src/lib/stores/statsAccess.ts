import { derived } from 'svelte/store';
import { page } from '$app/stores';
import { hasStatsAccess } from '$lib/shared/statsAccess';

/** hasStatsAccess for the current page's layout data (user, authorizedDevices). */
export const statsAccess = derived(page, ($page) => {
	const d = ($page.data ?? {}) as {
		user?: { isAdmin?: boolean };
		authorizedDevices?: unknown[];
		everyDevice?: unknown[];
	};
	return hasStatsAccess(d.user, d.everyDevice ?? d.authorizedDevices);
});
