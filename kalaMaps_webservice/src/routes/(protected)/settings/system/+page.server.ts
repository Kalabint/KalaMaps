import type { RequestEvent } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/security/permissions';
import { listSettings, SETTINGS_REGISTRY } from '$lib/server/settings';
import { workerStatus, tableStatus, cronStatus, envStatus } from '$lib/server/status';

export const load = async (event: RequestEvent) => {
	requireAdmin(event.locals);
	const [overrides, workers, tables, cron] = await Promise.all([
		listSettings('webservice.'),
		workerStatus(),
		tableStatus(),
		cronStatus()
	]);
	return {
		schema: SETTINGS_REGISTRY.filter((s) => s.key.startsWith('webservice.')),
		overrides,
		workers,
		tables,
		cron,
		env: envStatus()
	};
};
