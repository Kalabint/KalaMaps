import type { RequestEvent } from '@sveltejs/kit';
import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { logger } from '$lib/logger';
import { MOBISTA_ENABLED } from '$lib/server/config';

// Keep this CHEAP — it runs on every settings navigation (it is the settings layout).
// Worker telemetry (km_workers + the fuposta km_h3_stats data-lag scan in workerStatus())
// is fetched client-side in +layout.svelte so it never blocks nav; here we only do a single
// indexed count. disabledUsers is admin-only.
export const load = async (event: RequestEvent) => {
	const user = event.locals.user!;
	if (!user.isAdmin) {
		return { sidebar: { disabledUsers: 0, mobistaEnabled: MOBISTA_ENABLED } };
	}
	try {
		const disabledUsers = await kmQuery<{ n: number }>(
			`SELECT count(*)::int AS n FROM km_users WHERE disabled AND NOT service`
		);
		return {
			sidebar: { disabledUsers: disabledUsers.rows[0].n, mobistaEnabled: MOBISTA_ENABLED }
		};
	} catch (err) {
		logger.warn('settings sidebar load failed', {
			message: err instanceof Error ? err.message : String(err)
		});
		return { sidebar: { disabledUsers: 0, mobistaEnabled: MOBISTA_ENABLED } };
	}
};
