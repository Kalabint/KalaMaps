import type { RequestEvent } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/security/permissions';
import { listSettings, SETTINGS_REGISTRY } from '$lib/server/settings';
import { envStatus } from '$lib/server/status';

// Page-state (the settings editor) + the static env read are server-rendered
// for an instant correct first paint. The live telemetry (workers, tables) is
// NOT rendered here — it is polled from /api/status/* client-side, so
// navigating to System waits on no telemetry probe.
export const load = async (event: RequestEvent) => {
	requireAdmin(event.locals);
	const overrides = await listSettings('webservice.');
	return {
		schema: SETTINGS_REGISTRY.filter((s) => s.key.startsWith('webservice.')),
		overrides,
		env: envStatus()
	};
};
