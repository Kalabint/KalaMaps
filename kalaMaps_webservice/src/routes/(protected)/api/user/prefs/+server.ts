import { json, error, type RequestEvent } from '@sveltejs/kit';
import { setUserPrefs } from '$lib/server/userPrefs';
import { publishShareChange } from '$lib/shared/shareBus';
import { USER_PREFS_GUARDS, USER_PREFS_KEYS, type UserPrefs } from '$lib/userPrefs';

/**
 * The session user's OWN UI preferences. Self-service by design — every logged-in
 * user may write this, and only for themselves: the id comes from the session,
 * never from the request, so there is no cross-user write to authorize.
 */
export async function PUT(event: RequestEvent) {
	const user = event.locals.user!;
	const body = (await event.request.json().catch(() => null)) as Record<string, unknown> | null;
	if (!body) throw error(400, 'Body must be a JSON object of preferences');

	// Partial by design: a page writes the one key it owns, and setUserPrefs merges
	// it with jsonb `||` rather than replacing the blob.
	const patch: Partial<UserPrefs> = {};
	for (const k of USER_PREFS_KEYS) {
		if (!(k in body)) continue;
		if (!USER_PREFS_GUARDS[k](body[k])) throw error(400, `Invalid ${k}: ${String(body[k])}`);
		Object.assign(patch, { [k]: body[k] });
	}
	if (Object.keys(patch).length === 0) throw error(400, 'No known preference in body');

	const prefs = await setUserPrefs(user.id, patch);
	// The sockets of this user's links take the circle up at once.
	if ('privacyCircle' in patch) publishShareChange();
	return json(prefs);
}
