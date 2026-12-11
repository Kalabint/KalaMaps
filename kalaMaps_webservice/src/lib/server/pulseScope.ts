import { error } from '@sveltejs/kit';
import { getUserDeviceRefs, getAllDeviceRefs } from '$lib/server/devices';
import { parseDeviceRefKey, type DeviceRef } from '$lib/deviceRef';

/**
 * The devices a /api/pulse* request may read: the session user's grant (admins:
 * all), narrowed by `server` and `device`, never widened. A `device` the grant
 * does not contain is a 403. Shared by /api/pulse and /api/pulse/routine so both
 * enforce one rule.
 */
export async function resolvePulseScope(
	user: { id: number; isAdmin: boolean },
	serverFilter: string | null,
	deviceParam: string | null
): Promise<DeviceRef[]> {
	const granted: DeviceRef[] = user.isAdmin
		? await getAllDeviceRefs()
		: await getUserDeviceRefs(user.id);
	if (granted.length === 0) return [];
	let scope = granted;
	if (serverFilter) scope = scope.filter((d) => d.serverId === serverFilter);
	if (deviceParam) {
		const ref = parseDeviceRefKey(deviceParam);
		// A bare "12" also selects it, matching the other device APIs.
		const match = ref
			? scope.filter((d) => d.serverId === ref.serverId && d.deviceId === ref.deviceId)
			: scope.filter((d) => d.deviceId === Number(deviceParam));
		if (match.length === 0) throw error(403, 'Not authorised for this device');
		scope = match;
	}
	return scope;
}
