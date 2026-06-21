import type { RequestEvent } from '@sveltejs/kit';
import { workerStatus } from '$lib/server/status';
import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { logger } from '$lib/logger';
import { MOBISTA_ENABLED } from '$lib/server/config';

export const load = async (event: RequestEvent) => {
	const user = event.locals.user!;
	if (!user.isAdmin) {
		return {
			sidebar: { workers: [], deadWorkers: 0, disabledUsers: 0, mobistaEnabled: MOBISTA_ENABLED }
		};
	}
	try {
		const workers = await workerStatus();
		const disabledUsers = await kmQuery<{ n: number }>(
			`SELECT count(*)::int AS n FROM km_users WHERE disabled AND NOT service`
		);
		return {
			sidebar: {
				workers: workers.map(({ name, alive, health }) => ({ name, alive, health })),
				deadWorkers: workers.filter((w) => !w.alive).length,
				disabledUsers: disabledUsers.rows[0].n,
				mobistaEnabled: MOBISTA_ENABLED
			}
		};
	} catch (err) {
		logger.warn('settings sidebar load failed', {
			message: err instanceof Error ? err.message : String(err)
		});
		return {
			sidebar: { workers: [], deadWorkers: 0, disabledUsers: 0, mobistaEnabled: MOBISTA_ENABLED }
		};
	}
};
