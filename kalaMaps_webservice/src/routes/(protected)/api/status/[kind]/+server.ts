import { json, error, type RequestEvent } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/security/permissions';
import {
	workerStatus,
	tableStatus,
	cronStatus,
	envStatus,
	healthStatus,
	backfillProgress
} from '$lib/server/status';

export async function GET(event: RequestEvent) {
	requireAdmin(event.locals);
	switch (event.params.kind) {
		case 'health':
			return json(await healthStatus());
		case 'workers':
			return json({ workers: await workerStatus() });
		case 'tables':
			return json({ tables: await tableStatus() });
		case 'cron':
			return json({ jobs: await cronStatus() });
		case 'config':
			return json({ env: envStatus() });
		case 'progress':
			return json(await backfillProgress());
		default:
			throw error(404, 'Unknown status kind');
	}
}
