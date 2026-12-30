import { error, type RequestEvent } from '@sveltejs/kit';
import type { SessionUser } from '$lib/types';
import { logger, genReqId } from '$lib/logger';
import { getAllDeviceRefs, getUserDeviceRefs } from '$lib/server/devices';
import { deviceRefKey, parseDeviceRefKey, parseDeviceRefs, type DeviceRef } from '$lib/deviceRef';
import { kmQuery } from '$lib/server/storage/kalamapsDb';

export interface AuthResult {
	authorized: boolean;
	reason?: string;
	allowedDevices?: DeviceRef[];
}

/**
 * Returns the devices the session user may see, as (serverId, deviceId) pairs,
 * from km_device_access (admins see every device in km_devices).
 *
 * The `device_ids` query param is a CSV of "serverId:deviceId" tokens. A bare
 * "deviceId" (no server) is accepted for backward compatibility and expands to
 * EVERY authorized server carrying that id — i.e. it does NOT disambiguate
 * across servers, so server-qualified tokens are required to avoid over-delivery.
 * With no param, all authorized devices are returned.
 */
export async function authorizeDevices(event: RequestEvent): Promise<AuthResult> {
	const reqId = genReqId();
	const user = event.locals.user;

	if (!user) {
		logger.warn(`Auth [${reqId}]: No session user`);
		return { authorized: false, reason: 'Not authenticated' };
	}

	const authorizedRefs = user.isAdmin ? await getAllDeviceRefs() : await getUserDeviceRefs(user.id);
	const authorizedByKey = new Set(authorizedRefs.map(deviceRefKey));

	const requestedStr = event.url.searchParams.get('device_ids');
	if (!requestedStr) {
		logger.debug(`Auth [${reqId}]: No device_ids param, returning all authorized`, {
			userId: user.id,
			count: authorizedRefs.length
		});
		return { authorized: true, allowedDevices: authorizedRefs };
	}

	const { refs, bareIds } = parseDeviceRefs(requestedStr);
	if (refs.length === 0 && bareIds.length === 0) {
		logger.warn(`Auth [${reqId}]: Invalid device_ids format or empty list`, {
			input: requestedStr
		});
		return { authorized: false, reason: 'Invalid or empty device_ids format' };
	}

	// Keep only what the user is granted; dedup by composite key.
	const allowed = new Map<string, DeviceRef>();
	for (const ref of refs) {
		const key = deviceRefKey(ref);
		if (authorizedByKey.has(key)) allowed.set(key, ref);
	}
	// Bare (legacy) ids name no server, so they grant every authorized server with that id.
	if (bareIds.length > 0) {
		const bareSet = new Set(bareIds);
		for (const ref of authorizedRefs) {
			if (bareSet.has(ref.deviceId)) allowed.set(deviceRefKey(ref), ref);
		}
	}

	const allowedDevices = [...allowed.values()];
	logger.debug(`Auth [${reqId}]: Filtered allowed devices`, { count: allowedDevices.length });
	return { authorized: true, allowedDevices };
}

/**
 * Per-device access check: admins pass for any known device (404 'Unknown device'
 * otherwise); non-admins need an effective km_device_access grant. A non-admin gets
 * the same 403 for unknown and ungranted devices, so the response does not reveal
 * which device ids exist. A grant implies the km_devices row (FK, ON DELETE CASCADE),
 * so non-admins need no existence query (which would also differ in timing).
 */
export async function requireDeviceAccess(
	locals: App.Locals,
	serverId: string,
	deviceId: number
): Promise<void> {
	const user = locals.user!;
	if (user.isAdmin) {
		const exists = await kmQuery(
			'SELECT 1 FROM km_devices WHERE server_id = $1 AND device_id = $2',
			[serverId, deviceId]
		);
		if (exists.rowCount === 0) throw error(404, 'Unknown device');
		return;
	}
	// Effective access = an allow grant AND no block (deny-overrides). Same rule
	// as getUserDeviceRefs, for the single-device path.
	const access = await kmQuery(
		`SELECT 1 FROM km_device_access WHERE user_id = $1 AND server_id = $2 AND device_id = $3 AND kind = 'allow'
		 AND NOT EXISTS (
		   SELECT 1 FROM km_device_access b
		   WHERE b.user_id = $1 AND b.server_id = $2 AND b.device_id = $3 AND b.kind = 'block'
		 )`,
		[user.id, serverId, deviceId]
	);
	if (access.rowCount === 0) throw error(403, 'No access to this device');
}

/** The `device` query param ("serverId:deviceId"), access-checked. */
export async function requireDeviceParam(event: RequestEvent): Promise<DeviceRef> {
	const ref = parseDeviceRefKey(event.url.searchParams.get('device') ?? '');
	if (!ref) throw error(400, 'device must be serverId:deviceId');
	await requireDeviceAccess(event.locals, ref.serverId, ref.deviceId);
	return ref;
}

export function requireAdmin(locals: App.Locals): SessionUser {
	const user = locals.user;
	if (!user?.isAdmin) throw error(403, 'Admin only');
	return user;
}

/**
 * Fleet-wide statistics (the h3 aggregates, route stats/ETA, reachability, predict-path)
 * fold every device together, so there is no per-device filter to apply. Instead the
 * account must hold at least one effective device grant (allow minus block). Admins pass.
 * Throws 403 otherwise.
 */
export async function requireStatsAccess(locals: App.Locals): Promise<void> {
	const user = locals.user!;
	if (user.isAdmin) return;
	if ((await getUserDeviceRefs(user.id)).length === 0) throw error(403, 'No device access');
}

/**
 * The device of a /api/devices/[id]/* read, access checked: ?server= is needed
 * only when several of the caller's servers carry the id.
 */
export async function requireDeviceIdParam(
	event: RequestEvent
): Promise<{ serverId: string; deviceId: number }> {
	const deviceId = Number(event.params.id);
	if (!Number.isSafeInteger(deviceId)) throw error(400, 'Invalid device id');

	const serverId = event.url.searchParams.get('server');
	if (serverId) {
		await requireDeviceAccess(event.locals, serverId, deviceId);
		return { serverId, deviceId };
	}
	const auth = await authorizeDevices(event);
	const matches = (auth.allowedDevices ?? []).filter((d) => d.deviceId === deviceId);
	if (matches.length === 0) throw error(403, 'No access to this device');
	if (matches.length > 1) throw error(400, 'Several servers have this id: add ?server=');
	return { serverId: matches[0].serverId, deviceId };
}
