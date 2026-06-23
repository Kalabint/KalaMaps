import { error, type RequestEvent } from '@sveltejs/kit';
import type { SessionUser } from '$lib/types';
import { logger, genReqId } from '$lib/logger';
import { getAllDeviceIds, getUserDeviceIds } from '$lib/server/devices';
import { kmQuery } from '$lib/server/storage/kalamapsDb';

export interface AuthResult {
	authorized: boolean;
	reason?: string;
	allowedDeviceIds?: number[];
}

/**
 * Returns the device IDs the session user may see, from km_device_access
 * (admins see every device in km_devices).
 *
 * If no `device_ids` query param is present, all authorized IDs are returned.
 * If `device_ids` is present, the result is intersected with the authorized set.
 */
export async function authorizeDevices(event: RequestEvent): Promise<AuthResult> {
	const reqId = genReqId();
	const user = event.locals.user;

	if (!user) {
		logger.warn(`Auth [${reqId}]: No session user`);
		return { authorized: false, reason: 'Not authenticated' };
	}

	const authorizedIds = user.isAdmin ? await getAllDeviceIds() : await getUserDeviceIds(user.id);
	const authorizedSet = new Set(authorizedIds);

	const requestedDeviceIdsStr = event.url.searchParams.get('device_ids');
	if (!requestedDeviceIdsStr) {
		logger.debug(`Auth [${reqId}]: No device_ids param, returning all authorized`, {
			userId: user.id,
			count: authorizedSet.size
		});
		return { authorized: true, allowedDeviceIds: authorizedIds };
	}

	const requestedDeviceIds = requestedDeviceIdsStr
		.split(',')
		.map((id) => parseInt(id.trim()))
		.filter((id) => !isNaN(id));

	if (requestedDeviceIds.length === 0) {
		logger.warn(`Auth [${reqId}]: Invalid device_ids format or empty list`, {
			input: requestedDeviceIdsStr
		});
		return { authorized: false, reason: 'Invalid or empty device_ids format' };
	}

	const allowedDeviceIds = requestedDeviceIds.filter((id) => authorizedSet.has(id));
	logger.debug(`Auth [${reqId}]: Filtered allowed device IDs`, { count: allowedDeviceIds.length });

	return { authorized: true, allowedDeviceIds };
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
	// as getUserDeviceIds, for the single-device path.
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
