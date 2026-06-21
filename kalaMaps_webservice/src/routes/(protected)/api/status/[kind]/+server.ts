import { json, error, type RequestEvent } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/security/permissions';
import { getUserDeviceIds } from '$lib/server/devices';
import {
	workerStatus,
	tableStatus,
	envStatus,
	healthStatus,
	backfillProgress
} from '$lib/server/status';

export async function GET(event: RequestEvent) {
	// Per-device coverage/processing progress is visible to NON-admins too, scoped to their
	// granted devices (the same km_device_access scoping as the device list). The other
	// kinds are Control Plane (system internals) and stay admin-only.
	if (event.params.kind === 'progress') {
		const user = event.locals.user!;
		const deviceIds = user.isAdmin ? null : await getUserDeviceIds(user.id);
		return json(await backfillProgress(deviceIds));
	}
	requireAdmin(event.locals);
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
