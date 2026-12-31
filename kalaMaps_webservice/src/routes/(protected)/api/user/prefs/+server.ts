import { json, error, type RequestEvent } from '@sveltejs/kit';
import { publishListChange } from '$lib/shared/pushBus';
import { hiddenKeys } from '$lib/utils/deviceLooks';
import { setUserPrefs } from '$lib/server/userPrefs';
import { isSharedAccount, setBrowserPrefs } from '$lib/server/sharedPrefs';
import { USER_PREFS_GUARDS, USER_PREFS_KEYS, type UserPrefs } from '$lib/userPrefs';

/**
 * The session user's OWN UI preferences. Self-service by design — every logged-in
 * user may write this, and only for themselves: the id comes from the session,
 * never from the request, so there is no cross-user write to authorize. An account
 * shared by many keeps them per browser (sharedPrefs.ts).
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

	// Nothing is written that another browser of the account would see.
	if (isSharedAccount(user)) return json(setBrowserPrefs(event, user, patch));

	const stored = await setUserPrefs(user.id, patch);
	// A device hidden or shown is a changed list for the user's other open pages.
	const hidden = (looks: UserPrefs['deviceLooks']) => hiddenKeys(looks).sort().join();
	if (patch.deviceLooks && hidden(patch.deviceLooks) !== hidden(user.prefs.deviceLooks))
		publishListChange();
	return json(stored);
}
