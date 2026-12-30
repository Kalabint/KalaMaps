import { json, type RequestEvent } from '@sveltejs/kit';
import { logger, genReqId } from '$lib/logger';
import { listDevices, listUserDevices, type KmDevice } from '$lib/server/devices';

/**
 * A device as an access key gets it. Without the uniqueId, which a phone posts positions
 * with (/api/osmand): a read-only key must not hand out the means to write. Without the
 * personal details and `edited`, which is for the page.
 */
function forKey({ uniqueId: _u, phone: _p, contact: _c, note: _n, edited: _e, ...d }: KmDevice) {
	return d;
}

/**
 * Devices the session user may see, from km_device_access in kalamaps_db
 * (admins see every device in km_devices). Populated by OIDC login
 * imports and manageable per-user in /settings/users.
 */
export async function GET(event: RequestEvent) {
	const { locals } = event;
	const reqId = genReqId();
	const user = locals.user!;
	logger.debug(`API /api/devices [${reqId}]`, { userId: user.id });

	const devices = user.isAdmin ? await listDevices() : await listUserDevices(user.id);

	logger.debug(`API /api/devices [${reqId}]: ok`, { count: devices.length });
	return json(locals.apiKey ? devices.map(forKey) : devices);
}
