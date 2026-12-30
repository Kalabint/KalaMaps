import { json, type RequestEvent } from '@sveltejs/kit';
import { logger, genReqId } from '$lib/logger';
import { listDevices, listUserDevices } from '$lib/server/devices';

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
	// A phone's uniqueId is what it posts positions with (/api/osmand): a read-only
	// key must not hand out the means to write.
	return json(locals.apiKey ? devices.map(({ uniqueId: _, ...d }) => d) : devices);
}
