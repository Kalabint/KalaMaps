import { json, type RequestEvent } from '@sveltejs/kit';
import { logger, genReqId } from '$lib/logger';
import { listDevices, listUserDevices, type KmDevice } from '$lib/server/devices';
import { hiddenKeys } from '$lib/utils/deviceLooks';
import { deviceRefKey } from '$lib/deviceRef';
import { DEVICE_FIELDS } from '$lib/shared/deviceFields';

/**
 * What an access key does not get: the uniqueId, which a phone posts positions with
 * (/api/osmand), as a read-only key must not hand out the means to write; the personal
 * details; and `edited`, which is for the page.
 */
const NOT_FOR_KEYS: string[] = [
	'uniqueId',
	'edited',
	...DEVICE_FIELDS.filter((f) => f.personal).map((f) => f.key)
];

const forKey = (device: KmDevice) =>
	Object.fromEntries(Object.entries(device).filter(([k]) => !NOT_FOR_KEYS.includes(k)));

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
	// What the user hid is theirs for the app's own pages; a key's list is the same as ever.
	if (locals.apiKey) return json(devices.map(forKey));
	const hidden = new Set(hiddenKeys(user.prefs.deviceLooks));
	return json(
		devices.map((d) =>
			hidden.has(deviceRefKey({ serverId: d.serverId, deviceId: d.id }))
				? { ...d, hidden: true }
				: d
		)
	);
}
