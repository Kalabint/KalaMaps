import { error, type RequestEvent } from '@sveltejs/kit';
import type { SessionUser } from '$lib/types';
import { logger, genReqId } from '$lib/logger';
import {
	getAllDeviceRefs,
	getUserDeviceRefs,
	deviceRefKey,
	type DeviceRef
} from '$lib/server/devices';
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

	const tokens = requestedStr
		.split(',')
		.map((t) => t.trim())
		.filter((t) => t.length > 0);
	if (tokens.length === 0) {
		logger.warn(`Auth [${reqId}]: Invalid device_ids format or empty list`, {
			input: requestedStr
		});
		return { authorized: false, reason: 'Invalid or empty device_ids format' };
	}

	// Resolve each token against the authorized set; dedup by composite key.
	const allowed = new Map<string, DeviceRef>();
	for (const tok of tokens) {
		const sep = tok.lastIndexOf(':');
		if (sep > 0) {
			// "serverId:deviceId" — exact, server-qualified
			const serverId = tok.slice(0, sep);
			const deviceId = parseInt(tok.slice(sep + 1));
			if (isNaN(deviceId)) continue;
			const key = deviceRefKey({ serverId, deviceId });
			if (authorizedByKey.has(key)) allowed.set(key, { serverId, deviceId });
		} else {
			// bare "deviceId" — legacy: match every authorized server with that id
			const deviceId = parseInt(tok);
			if (isNaN(deviceId)) continue;
			for (const ref of authorizedRefs) {
				if (ref.deviceId === deviceId) allowed.set(deviceRefKey(ref), ref);
			}
		}
	}

	const allowedDevices = [...allowed.values()];
	logger.debug(`Auth [${reqId}]: Filtered allowed devices`, { count: allowedDevices.length });
	return { authorized: true, allowedDevices };
}

/**
 * Per-device access check: admins pass; others need a km_device_access grant.
 * Throws 404 for unknown devices, 403 without a grant.
 */
export async function requireDeviceAccess(
	locals: App.Locals,
	serverId: string,
	deviceId: number
): Promise<void> {
	const user = locals.user!;
	const exists = await kmQuery('SELECT 1 FROM km_devices WHERE server_id = $1 AND device_id = $2', [
		serverId,
		deviceId
	]);
	if (exists.rowCount === 0) throw error(404, 'Unknown device');
	if (user.isAdmin) return;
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

export function requireAdmin(locals: App.Locals): SessionUser {
	const user = locals.user;
	if (!user?.isAdmin) throw error(403, 'Admin only');
	return user;
}
