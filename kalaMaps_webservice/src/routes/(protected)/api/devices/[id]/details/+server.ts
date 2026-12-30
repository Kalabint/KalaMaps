import { json, error, type RequestEvent } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/security/permissions';
import { editDeviceDetails, getDeviceDetails } from '$lib/server/deviceDetails';
import { syncDevice } from '$lib/server/devices';
import { audit } from '$lib/server/security/audit';
import {
	DEVICE_FIELDS,
	deviceFieldError,
	type DeviceFieldKey,
	type DeviceValues
} from '$lib/shared/deviceFields';

/**
 * PATCH /api/devices/[id]/details  { serverId, name?, category?, model?, phone?, contact?,
 * note?, reset? }
 *
 * Admin sets details of a device, for all its users; "" or null empties a field (not the
 * name). `reset` lists fields given back to the Traccar sync: the device is read from its
 * connection at once, and where that does not answer the next sync fills them.
 */
export async function PATCH(event: RequestEvent) {
	const admin = requireAdmin(event.locals);
	const id = parseInt(event.params.id!);
	if (isNaN(id)) throw error(400, 'Invalid device id');
	const body = await event.request.json().catch(() => null);
	const serverId = typeof body?.serverId === 'string' ? body.serverId : null;
	if (!serverId) throw error(400, 'Body must include serverId');

	const values: DeviceValues = {};
	for (const field of DEVICE_FIELDS) {
		const sent: unknown = body[field.key];
		if (sent === undefined) continue;
		if (sent !== null && typeof sent !== 'string') throw error(400, `${field.label}: text`);
		const value = sent?.trim() ?? '';
		const bad = deviceFieldError(field, value);
		if (bad) throw error(400, bad);
		values[field.key] = value || null;
	}
	const synced: string[] = DEVICE_FIELDS.filter((f) => f.sync).map((f) => f.key);
	const reset: unknown = body.reset ?? [];
	if (!Array.isArray(reset) || !reset.every((f) => synced.includes(f)))
		throw error(400, `reset: a list of ${synced.join(', ')}`);
	if (!Object.keys(values).length && !reset.length) throw error(400, 'Nothing to change');

	const done = await editDeviceDetails(serverId, id, {
		values,
		reset: reset as DeviceFieldKey[]
	});
	if (!done) throw error(404, 'No such device');
	let { now } = done;
	if (reset.length && now.source === 'traccar') {
		await syncDevice(serverId, id);
		now = (await getDeviceDetails(serverId, id)) ?? now;
	}
	await audit(admin, 'device-details', `device:${serverId}:${id}`, {
		old: done.old,
		new: now.values,
		reset
	});
	return json({ ok: true, serverId, deviceId: id, values: now.values, edited: now.edited });
}
