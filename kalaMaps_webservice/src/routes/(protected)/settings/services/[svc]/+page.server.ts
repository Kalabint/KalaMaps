import { error } from '@sveltejs/kit';
import type { RequestEvent } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/security/permissions';
import { listSettings, SETTINGS_REGISTRY } from '$lib/server/settings';
import { listTiers, defaultTiers } from '$lib/server/tiers';
import { listJobs, KNOWN_KINDS } from '$lib/server/jobs';
import { listSchedules } from '$lib/server/schedules';
import { MOBISTA_ENABLED } from '$lib/server/config';

// the optional sidecar is gated out — its service page 404s while off
const SERVICES = ['loader', 'pruner', 'fuposta', ...(MOBISTA_ENABLED ? ['mobista'] : [])];

// The output table each service maintains — shown as the service's freshness.
const OUTPUT_TABLE: Record<string, string> = {
	loader: 'km_positions',
	pruner: 'km_pruned',
	fuposta: 'km_h3_agg_v2'
};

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
		// Worker heartbeat + output-table freshness are LAZY-loaded client-side from
		// /api/status/{workers,tables} — those scans (km_h3_stats / big tables) are slow
		// and would block the whole page if awaited here. The client filters workers by
		// name and tables by this name.
		outputTableName: OUTPUT_TABLE[svc] ?? null,
		schedules: schedules.filter((s) => s.kind.startsWith(svc + '.')),
		activeJobs: activeJobs.filter(
			(j) => j.kind.startsWith(svc + '.') && (j.status === 'queued' || j.status === 'running')
		),
		tiers: svc === 'pruner' ? await listTiers() : [],
		tierDefaults: svc === 'pruner' ? defaultTiers() : []
	};
};
