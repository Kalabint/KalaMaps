import type { RequestEvent } from '@sveltejs/kit';
import { workerStatus } from '$lib/server/status';
import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { logger } from '$lib/logger';

export const load = async (event: RequestEvent) => {
	const user = event.locals.user!;
	if (!user.isAdmin) {
		return { sidebar: { workers: [], runningJobs: 0, deadWorkers: 0 } };
	}
	try {
		const workers = await workerStatus();
		const running = await kmQuery<{ n: number }>(
			`SELECT count(*)::int AS n FROM km_jobs WHERE status IN ('queued','running')`
		);
		return {
			sidebar: {
				workers: workers.map(({ name, alive }) => ({ name, alive })),
				runningJobs: running.rows[0].n,
				deadWorkers: workers.filter((w) => !w.alive).length
			}
		};
	} catch (err) {
		logger.warn('settings sidebar load failed', {
			message: err instanceof Error ? err.message : String(err)
		});
		return { sidebar: { workers: [], runningJobs: 0, deadWorkers: 0 } };
	}
};
