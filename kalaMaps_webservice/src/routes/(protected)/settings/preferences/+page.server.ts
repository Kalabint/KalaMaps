import type { PageServerLoad } from './$types';
import { DEVICE_SECONDARY_FIELDS } from '$lib/userPrefs';

// The viewer's own preferences — no admin gate, and nothing to fetch: the
// session already carries the normalized prefs blob.
export const load: PageServerLoad = ({ locals }) => ({
	prefs: locals.user!.prefs,
	deviceSecondaryFields: DEVICE_SECONDARY_FIELDS
});
