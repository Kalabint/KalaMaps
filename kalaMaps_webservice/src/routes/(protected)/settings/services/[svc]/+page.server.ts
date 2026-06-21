import { error } from '@sveltejs/kit';
import type { RequestEvent } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/security/permissions';
import { listSettings, SETTINGS_REGISTRY } from '$lib/server/settings';
import { listTiers, defaultTiers } from '$lib/server/tiers';
import { listJobs, KNOWN_KINDS } from '$lib/server/jobs';
import { listSchedules } from '$lib/server/schedules';
import { workerStatus, tableStatus } from '$lib/server/status';
import { MOBISTA_ENABLED } from '$lib/server/config';

// the optional sidecar is gated out — its service page 404s while off
const SERVICES = ['loader', 'pruner', 'fuposta', ...(MOBISTA_ENABLED ? ['mobista'] : [])];

// The output table each service maintains — shown as the service's freshness.
const OUTPUT_TABLE: Record<string, string> = {
	loader: 'km_positions',
	pruner: 'km_pruned',
	fuposta: 'km_h3_stats'
};

export const load = async (event: RequestEvent) => {
	requireAdmin(event.locals);
	const svc = event.params.svc!;
	if (!SERVICES.includes(svc)) throw error(404, 'Unknown service');

	const kinds = Object.entries(KNOWN_KINDS)
		.filter(([, v]) => v.service === svc)
		.map(([k, v]) => ({ kind: k, schedulable: v.schedulable }));

	const [overrides, schedules, activeJobs, workers, tables] = await Promise.all([
		listSettings(svc + '.'),
		listSchedules(),
		listJobs({ limit: 100 }),
		workerStatus(),
		tableStatus()
	]);

	// The worker heartbeats under its own name (fuposta as 'fuposta-ingestor').
	const worker = workers.find((w) => w.name === svc || w.name.startsWith(svc + '-')) ?? null;
	const outputTable = OUTPUT_TABLE[svc]
		? (tables.find((t) => t.name === OUTPUT_TABLE[svc]) ?? null)
		: null;

	return {
		svc,
		schema: SETTINGS_REGISTRY.filter((s) => s.key.startsWith(svc + '.')),
		overrides,
		kinds,
		worker,
		outputTable,
		schedules: schedules.filter((s) => s.kind.startsWith(svc + '.')),
		activeJobs: activeJobs.filter(
			(j) => j.kind.startsWith(svc + '.') && (j.status === 'queued' || j.status === 'running')
		),
		tiers: svc === 'pruner' ? await listTiers() : [],
		tierDefaults: svc === 'pruner' ? defaultTiers() : []
	};
};
