import { error } from '@sveltejs/kit';
import type { RequestEvent } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/security/permissions';
import { listSettings, SETTINGS_REGISTRY } from '$lib/server/settings';
import { listTiers, defaultTiers } from '$lib/server/tiers';
import { listJobs, KNOWN_KINDS } from '$lib/server/jobs';
import { listDevices, serverNames } from '$lib/server/devices';

const SERVICES = ['loader', 'pruner', 'fuposta'];

// The output table each service maintains — shown as the service's freshness.
const OUTPUT_TABLE: Record<string, string> = {
	loader: 'km_positions',
	pruner: 'km_pruned',
	fuposta: 'km_h3_agg'
};

export const load = async (event: RequestEvent) => {
	requireAdmin(event.locals);
	const svc = event.params.svc!;
	if (!SERVICES.includes(svc)) throw error(404, 'Unknown service');

	const kinds = Object.entries(KNOWN_KINDS)
		.filter(([, v]) => v.service === svc)
		.map(([k]) => ({ kind: k }));

	// The loader and pruner jobs can be limited to devices: their choice lists them.
	const withDevices = svc === 'loader' || svc === 'pruner';
	const [overrides, activeJobs, devices, names] = await Promise.all([
		listSettings(svc + '.'),
		listJobs({ limit: 100 }),
		withDevices ? listDevices() : Promise.resolve([]),
		withDevices ? serverNames() : Promise.resolve({} as Record<string, string>)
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
		activeJobs: activeJobs.filter(
			(j) => j.kind.startsWith(svc + '.') && (j.status === 'queued' || j.status === 'running')
		),
		devices: devices.map((d) => ({
			serverId: d.serverId,
			id: d.id,
			name: d.name,
			disabled: d.disabled
		})),
		serverNames: names,
		tiers: svc === 'pruner' ? await listTiers() : [],
		tierDefaults: svc === 'pruner' ? defaultTiers() : []
	};
};
