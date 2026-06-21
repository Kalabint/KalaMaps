import type { RequestEvent } from '@sveltejs/kit';
import { listSettings, SETTINGS_REGISTRY } from '$lib/server/settings';
import { envStatus } from '$lib/server/status';
import { env } from '$env/dynamic/private';

// The System page is read-only-visible to any logged-in user: the status surfaces
// (workers, tables, redacted env, build version) are system observation, not control.
// The km_settings EDITOR (schema + overrides) is admin-only — non-admins get []
// and the page hides the editor section entirely.
//
// Page-state (the settings editor) + the static env read are server-rendered for an
// instant correct first paint. The live telemetry (workers, tables) is NOT rendered
// here — it is polled from /api/status/* client-side, so navigating to System waits
// on no telemetry probe.
export const load = async (event: RequestEvent) => {
	const isAdmin = !!event.locals.user?.isAdmin;
	const overrides = isAdmin ? await listSettings('webservice.') : [];
	return {
		isAdmin,
		schema: isAdmin ? SETTINGS_REGISTRY.filter((s) => s.key.startsWith('webservice.')) : [],
		overrides,
		env: envStatus(),
		// Full build string (with the git sha, e.g. v3.1.2+3a75a3b) — the exact commit
		// the running container was built from. The login footer shows the short one.
		build: env.KALAMAPS_VERSION || env.PUBLIC_KALAMAPS_VERSION || 'dev'
	};
};
