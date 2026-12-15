import type { RequestEvent } from '@sveltejs/kit';
import { listSettings, SETTINGS_REGISTRY } from '$lib/server/settings';
import { envStatus } from '$lib/server/status';
import { env } from '$env/dynamic/private';

// The System page is read-only-visible to any logged-in user: the live status surfaces
// (workers, tables, build version) are system observation, not control. The km_settings
// EDITOR (schema + overrides) and the redacted env list match /api/status/config and are
// admin-only — non-admins get [] for both, and the page hides those sections entirely.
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
		env: isAdmin ? envStatus() : [],
		// Version + build number + sha, e.g. v3.2.0+156e7d0 — the exact commit the running
		// container was built from. The login footer shows the same minus the sha. No
		// PUBLIC_ fallback here: $env/dynamic/private excludes PUBLIC_-prefixed vars, so
		// the one that used to sit in this chain could never have fired.
		build: env.KALAMAPS_VERSION || 'dev'
	};
};
