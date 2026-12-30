import type { RequestEvent } from '@sveltejs/kit';
import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { logger } from '$lib/logger';
import { buildSettingsNav } from '$lib/settingsNav';
import { commentsEnabled } from '$lib/server/commentsAccess';

// Keep this CHEAP — it runs on every settings navigation (it is the settings layout).
// The nav gater decides the sidebar items from locals.user (reliable + synchronous on
// the server), so they render correctly on first paint instead of being gated on
// reactive client state (page.data.user) that is undefined mid-navigation. Worker
// telemetry (km_workers + the fuposta data-lag scan) stays CLIENT-side in +layout.svelte
// so it never blocks nav; here we only do a single indexed count for the admin badge.
export const load = async (event: RequestEvent) => {
	const user = event.locals.user!;
	const isAdmin = user.isAdmin;
	const nav = buildSettingsNav({ isAdmin, comments: isAdmin && (await commentsEnabled()) });

	let disabledUsers = 0;
	if (isAdmin) {
		try {
			const r = await kmQuery<{ n: number }>(
				`SELECT count(*)::int AS n FROM km_users WHERE disabled AND NOT service`
			);
			disabledUsers = r.rows[0].n;
		} catch (err) {
			logger.warn('settings sidebar load failed', {
				message: err instanceof Error ? err.message : String(err)
			});
		}
	}

	// The viewer's choice (Preferences) to see internal names on the settings pages.
	const showInternals = user.prefs.showInternalNames === true;
	return { nav, isAdmin, showInternals, sidebar: { disabledUsers } };
};
