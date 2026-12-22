import { json, error, type RequestEvent } from '@sveltejs/kit';
import { getUserDeviceRefs } from '$lib/server/devices';
import { requireAdmin } from '$lib/server/security/permissions';
import { withDevicePoints } from '$lib/server/devicePoints';
import {
	workerStatus,
	tableStatus,
	envStatus,
	healthStatus,
	backfillProgress,
	pipelineStatus
} from '$lib/server/status';

// GET-only, all kinds read-only and visible to any logged-in user (the hooks-level
// auth already gated this route to a valid session; config is the exception):
//   progress — per-device backfill and stored positions, scoped to the caller's granted devices
//   workers / tables / health / pipeline — system liveness (counts only, no secrets)
//   config — admin only: the env list (DB user/host, Traccar URL); envStatus() REDACTS
//     SECRET/PASSWORD/TOKEN/KEY to ••••••••. No UI fetches it; the System page gets
//     envStatus() from its own server load.
// The admin-only surface is the km_settings EDITOR (the /api/settings PUT/DELETE
// routes + the System page editor), NOT this read-only status feed.
export async function GET(event: RequestEvent) {
	if (event.params.kind === 'progress') {
		const user = event.locals.user!;
		// backfillProgress is server-blind (filters by device_id only); collapse the
		// granted pairs to ids here. A cross-server device shows merged progress — a
		// known limitation.
		const deviceIds = user.isAdmin
			? null
			: (await getUserDeviceRefs(user.id)).map((r) => r.deviceId);
		return json(await withDevicePoints(await backfillProgress(deviceIds)));
	}
	switch (event.params.kind) {
		case 'health':
			return json(await healthStatus());
		case 'workers':
			return json({ workers: await workerStatus() });
		case 'tables':
			return json({ tables: await tableStatus() });
		case 'pipeline':
			return json(await pipelineStatus());
		case 'config':
			requireAdmin(event.locals);
			return json({ env: envStatus() });
		default:
			throw error(404, 'Unknown status kind');
	}
}
