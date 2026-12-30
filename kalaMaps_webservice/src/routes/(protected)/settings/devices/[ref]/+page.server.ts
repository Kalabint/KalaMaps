/** The settings of one device, for everyone who may see it. */
import { error, isHttpError } from '@sveltejs/kit';
import { deviceRefKey, parseDeviceRefKey } from '$lib/deviceRef';
import { requireDeviceAccess } from '$lib/server/security/permissions';
import { queryRecentValues } from '$lib/server/storage/lastFix';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params }) => {
	const ref = parseDeviceRefKey(params.ref);
	if (!ref) throw error(404, 'Unknown device');
	try {
		await requireDeviceAccess(locals, ref.serverId, ref.deviceId);
	} catch (e) {
		// Another's device is not said to exist.
		if (isHttpError(e, 403)) throw error(404, 'Unknown device');
		throw e;
	}
	return {
		ref: deviceRefKey(ref),
		values: await queryRecentValues(ref.serverId, ref.deviceId),
		prefs: locals.user!.prefs
	};
};
