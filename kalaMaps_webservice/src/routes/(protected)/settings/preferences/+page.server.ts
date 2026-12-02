import type { PageServerLoad } from './$types';
import { DEVICE_SECONDARY_FIELDS } from '$lib/userPrefs';
import { ownPasswordState } from '$lib/server/security/ownPassword';

// The viewer's own preferences — no admin gate. The prefs come with the session;
// whether the password may be changed is read from the account's row.
export const load: PageServerLoad = async ({ locals }) => ({
	prefs: locals.user!.prefs,
	deviceSecondaryFields: DEVICE_SECONDARY_FIELDS,
	passwordState: await ownPasswordState(locals.user!.id),
	username: locals.user!.username
});
