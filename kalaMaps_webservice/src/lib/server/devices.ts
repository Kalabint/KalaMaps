import { appQuery } from '$lib/server/storage/appDb';

export interface KmDevice {
	id: number;
	name: string;
	disabled: boolean;
}

export interface KmDevicePolicy extends KmDevice {
	h3: boolean;
	mobista: boolean;
}

interface DeviceRow {
	device_id: string;
	name: string;
	disabled: boolean;
	proc_h3?: boolean;
	proc_mobista?: boolean;
}

function rowToDevice(row: DeviceRow): KmDevice {
	return { id: parseInt(row.device_id), name: row.name, disabled: row.disabled };
}

export async function listDevices(): Promise<KmDevice[]> {
	const r = await appQuery<DeviceRow>(
		'SELECT device_id, name, disabled FROM km_devices_meta ORDER BY device_id'
	);
	return r.rows.map(rowToDevice);
}

export async function listUserDevices(userId: number): Promise<KmDevice[]> {
	const r = await appQuery<DeviceRow>(
		`SELECT m.device_id, m.name, m.disabled
		 FROM km_devices_meta m
		 JOIN km_device_access a ON a.device_id = m.device_id
		 WHERE a.user_id = $1
		 ORDER BY m.device_id`,
		[userId]
	);
	return r.rows.map(rowToDevice);
}

export async function getUserDeviceIds(userId: number): Promise<number[]> {
	const r = await appQuery<{ device_id: string }>(
		'SELECT device_id FROM km_device_access WHERE user_id = $1',
		[userId]
	);
	return r.rows.map((row) => parseInt(row.device_id));
}

export async function getAllDeviceIds(): Promise<number[]> {
	const r = await appQuery<{ device_id: string }>('SELECT device_id FROM km_devices_meta');
	return r.rows.map((row) => parseInt(row.device_id));
}

/** Replaces a user's device grants with the given set (admin UI). */
export async function setUserDevices(userId: number, deviceIds: number[]): Promise<void> {
	await appQuery('DELETE FROM km_device_access WHERE user_id = $1', [userId]);
	if (deviceIds.length > 0) {
		await appQuery(
			`INSERT INTO km_device_access (user_id, device_id)
			 SELECT $1, unnest($2::bigint[]) ON CONFLICT DO NOTHING`,
			[userId, deviceIds]
		);
	}
}

/** Upserts device metadata and grants the user access (OIDC login import). */
export async function importDevicesForUser(userId: number, devices: KmDevice[]): Promise<void> {
	if (devices.length === 0) return;
	await appQuery(
		`INSERT INTO km_devices_meta (device_id, name, disabled)
		 SELECT unnest($1::bigint[]), unnest($2::text[]), unnest($3::boolean[])
		 ON CONFLICT (device_id)
		 DO UPDATE SET name = EXCLUDED.name, disabled = EXCLUDED.disabled`,
		[devices.map((d) => d.id), devices.map((d) => d.name), devices.map((d) => d.disabled)]
	);
	await appQuery(
		`INSERT INTO km_device_access (user_id, device_id)
		 SELECT $1, unnest($2::bigint[]) ON CONFLICT DO NOTHING`,
		[userId, devices.map((d) => d.id)]
	);
}

/** Devices with their processing-consent flags; userId null = all devices. */
export async function listDevicePolicies(userId: number | null): Promise<KmDevicePolicy[]> {
	const r =
		userId === null
			? await appQuery<DeviceRow>(
					`SELECT device_id, name, disabled, proc_h3, proc_mobista
					 FROM km_devices_meta ORDER BY device_id`
				)
			: await appQuery<DeviceRow>(
					`SELECT m.device_id, m.name, m.disabled, m.proc_h3, m.proc_mobista
					 FROM km_devices_meta m
					 JOIN km_device_access a ON a.device_id = m.device_id
					 WHERE a.user_id = $1 ORDER BY m.device_id`,
					[userId]
				);
	return r.rows.map((row) => ({
		...rowToDevice(row),
		h3: row.proc_h3!,
		mobista: row.proc_mobista!
	}));
}

export async function getProcessingFlags(
	deviceId: number
): Promise<{ h3: boolean; mobista: boolean } | null> {
	const r = await appQuery<DeviceRow>(
		'SELECT device_id, name, disabled, proc_h3, proc_mobista FROM km_devices_meta WHERE device_id = $1',
		[deviceId]
	);
	if (r.rowCount === 0) return null;
	return { h3: r.rows[0].proc_h3!, mobista: r.rows[0].proc_mobista! };
}

export async function setProcessingFlag(
	deviceId: number,
	gate: 'h3' | 'mobista',
	enabled: boolean
): Promise<void> {
	const col = gate === 'h3' ? 'proc_h3' : 'proc_mobista';
	await appQuery(`UPDATE km_devices_meta SET ${col} = $2 WHERE device_id = $1`, [
		deviceId,
		enabled
	]);
}
