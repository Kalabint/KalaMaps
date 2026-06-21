import { json, error, type RequestEvent } from '@sveltejs/kit';
import { getUserDeviceIds } from '$lib/server/devices';
import {
	workerStatus,
	tableStatus,
	envStatus,
	healthStatus,
	backfillProgress
} from '$lib/server/status';

// GET-only, all kinds read-only and visible to any logged-in user (the hooks-level
// auth already gated this route to a valid session):
//   progress — per-device backfill, scoped to the caller's granted devices
//   workers / tables / health — system liveness (counts only, no secrets)
//   config — the env panel; envStatus() REDACTS SECRET/PASSWORD/TOKEN/KEY to ••••••••
// The admin-only surface is the km_settings EDITOR (the /api/settings PUT/DELETE
// routes + the System page editor), NOT this read-only status feed.
export async function GET(event: RequestEvent) {
	if (event.params.kind === 'progress') {
		const user = event.locals.user!;
		const deviceIds = user.isAdmin ? null : await getUserDeviceIds(user.id);
		return json(await backfillProgress(deviceIds));
	}
	switch (event.params.kind) {
		case 'health':
			return json(await healthStatus());
		case 'workers':
			return json({ workers: await workerStatus() });
		case 'tables':
			return json({ tables: await tableStatus() });
		case 'config':
			return json({ env: envStatus() });
		default:
			throw error(404, 'Unknown status kind');
	}
}
