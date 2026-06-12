import { error } from '@sveltejs/kit';
import type { RequestEvent } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/security/permissions';
import { listSettings, SETTINGS_REGISTRY } from '$lib/server/settings';
import { listTiers, defaultTiers } from '$lib/server/tiers';
import { listJobs, KNOWN_KINDS } from '$lib/server/jobs';
import { listSchedules } from '$lib/server/schedules';

const SERVICES = ['pruner', 'fuposta', 'mobista'];

export const load = async (event: RequestEvent) => {
	requireAdmin(event.locals);
	const svc = event.params.svc!;
	if (!SERVICES.includes(svc)) throw error(404, 'Unknown service');

	const kinds = Object.entries(KNOWN_KINDS)
		.filter(([, v]) => v.service === svc)
		.map(([k, v]) => ({ kind: k, schedulable: v.schedulable }));

	const [overrides, schedules, activeJobs] = await Promise.all([
		listSettings(svc + '.'),
		listSchedules(),
		listJobs({ limit: 100 })
	]);

	return {
		svc,
		schema: SETTINGS_REGISTRY.filter((s) => s.key.startsWith(svc + '.')),
		overrides,
		kinds,
		schedules: schedules.filter((s) => s.kind.startsWith(svc + '.')),
		activeJobs: activeJobs.filter(
			(j) => j.kind.startsWith(svc + '.') && (j.status === 'queued' || j.status === 'running')
		),
		tiers: svc === 'pruner' ? await listTiers() : [],
		tierDefaults: svc === 'pruner' ? defaultTiers() : []
	};
};
