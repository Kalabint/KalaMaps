/** The settings of one device, for everyone who may see it. */
import { error, isHttpError } from '@sveltejs/kit';
import { deviceRefKey, parseDeviceRefKey } from '$lib/deviceRef';
import { requireDeviceAccess } from '$lib/server/security/permissions';
import { getDeviceDetails } from '$lib/server/deviceDetails';
import { getEffectiveSetting } from '$lib/server/settings';
import type { QrParams } from '$lib/shared/phoneQr';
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
	const details = await getDeviceDetails(ref.serverId, ref.deviceId);
	if (!details) throw error(404, 'Unknown device');
	return {
		ref: deviceRefKey(ref),
		details,
		// The details are one for all users of a device (PATCH /api/devices/[id]/details).
		canEdit: locals.user!.isAdmin,
		values: await queryRecentValues(ref.serverId, ref.deviceId),
		prefs: locals.user!.prefs,
		// What the setup QR of a phone carries (shown to admins only).
		qrParams: locals.user!.isAdmin
			? ((await getEffectiveSetting('osmand.qr_params')) as QrParams)
			: undefined
	};
};
