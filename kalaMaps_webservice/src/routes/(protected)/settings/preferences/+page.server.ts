import type { PageServerLoad } from './$types';
import { DEVICE_SECONDARY_FIELDS } from '$lib/userPrefs';
import { ownPasswordState } from '$lib/server/security/ownPassword';
import { getEffectiveSetting } from '$lib/server/settings';
import { parseSpeedMarks } from '$lib/shared/speedMarks';

// The viewer's own preferences — no admin gate. The prefs come with the session;
// whether the password may be changed is read from the account's row.
export const load: PageServerLoad = async ({ locals }) => ({
	prefs: locals.user!.prefs,
	deviceSecondaryFields: DEVICE_SECONDARY_FIELDS,
	serverSpeedMarks: parseSpeedMarks(await getEffectiveSetting('webservice.speed_marks_kmh')) ?? [],
	passwordState: await ownPasswordState(locals.user!.id),
	username: locals.user!.username
});
