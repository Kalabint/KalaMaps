import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { normalizeUserPrefs, type UserPrefs } from '$lib/userPrefs';

/**
 * Merge a partial preference patch into km_users.prefs and return the new,
 * normalized set. jsonb `||` so a write of one key never clobbers the others
 * (the blob is written from several pages over time).
 *
 * Reads go through the session (validateSession selects prefs), so this module
 * is write-only — there is no getUserPrefs to drift from it.
 */
export async function setUserPrefs(userId: number, patch: Partial<UserPrefs>): Promise<UserPrefs> {
	const r = await kmQuery<{ prefs: unknown }>(
		`UPDATE km_users SET prefs = prefs || $2::jsonb WHERE id = $1 RETURNING prefs`,
		[userId, JSON.stringify(patch)]
	);
	return normalizeUserPrefs(r.rows[0]?.prefs);
}
