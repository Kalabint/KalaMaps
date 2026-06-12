import type { RequestEvent } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/security/permissions';
import { listJobs } from '$lib/server/jobs';
import { workerStatus } from '$lib/server/status';

export const load = async (event: RequestEvent) => {
	requireAdmin(event.locals);
	const [jobs, workers] = await Promise.all([listJobs({ limit: 50 }), workerStatus()]);
	return { jobs, workers };
};
