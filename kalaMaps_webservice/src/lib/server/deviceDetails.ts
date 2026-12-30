/**
 * Changes made in KalaMaps to a device's details (lib/shared/deviceFields.ts). The Traccar
 * sync (devices.ts) leaves the fields recorded in km_devices.edited alone.
 */
import type pg from 'pg';
import { kmTransaction } from '$lib/server/storage/kalamapsDb';
import { DEVICE_FIELDS, type DeviceFieldKey, type DeviceValues } from '$lib/shared/deviceFields';
import { publishListChange } from '$lib/shared/pushBus';

/** The one writer of values set here: a changed field of a synced device is recorded. */
export async function writeDeviceFields(
	db: pg.PoolClient,
	serverId: string,
	deviceId: number,
	values: DeviceValues
): Promise<void> {
	// Column names from the list, never from the caller's object.
	const keys = DEVICE_FIELDS.map((f) => f.key).filter((k) => values[k] !== undefined);
	if (keys.length === 0) return;
	const set = keys.map((k, i) => `${k} = $${i + 3}`);
	// SET reads the row as it was: only a value that differs counts as changed.
	const changed = keys.map((k, i) => `CASE WHEN ${k} IS DISTINCT FROM $${i + 3} THEN '${k}' END`);
	await db.query(
		`UPDATE km_devices SET ${set.join(', ')},
		        edited = CASE WHEN source = 'traccar' THEN ARRAY(
		          SELECT DISTINCT f FROM unnest(edited || ARRAY[${changed.join(', ')}]::text[]) f
		           WHERE f IS NOT NULL ORDER BY f) ELSE edited END
		  WHERE server_id = $1 AND device_id = $2`,
		[serverId, deviceId, ...keys.map((k) => values[k])]
	);
}

export interface StoredDetails {
	source: string;
	values: DeviceValues;
	edited: DeviceFieldKey[];
}

async function readDetails(
	db: pg.PoolClient,
	serverId: string,
	deviceId: number,
	lock = ''
): Promise<StoredDetails | null> {
	const r = await db.query(
		`SELECT source, edited, ${DEVICE_FIELDS.map((f) => f.key).join(', ')}
		   FROM km_devices WHERE server_id = $1 AND device_id = $2 ${lock}`,
		[serverId, deviceId]
	);
	const row = r.rows[0];
	if (!row) return null;
	return {
		source: row.source,
		edited: row.edited,
		values: Object.fromEntries(DEVICE_FIELDS.map((f) => [f.key, row[f.key]]))
	};
}

export const getDeviceDetails = (serverId: string, deviceId: number) =>
	kmTransaction((db) => readDetails(db, serverId, deviceId));

/**
 * Sets values and gives fields back to the sync (`reset`: they keep their value until
 * the next one). null = no such device.
 */
export async function editDeviceDetails(
	serverId: string,
	deviceId: number,
	change: { values: DeviceValues; reset: DeviceFieldKey[] }
): Promise<{ old: DeviceValues; now: StoredDetails } | null> {
	const done = await kmTransaction(async (db) => {
		const old = await readDetails(db, serverId, deviceId, 'FOR UPDATE');
		if (!old) return null;
		await writeDeviceFields(db, serverId, deviceId, change.values);
		if (change.reset.length)
			await db.query(
				`UPDATE km_devices SET edited = ARRAY(SELECT f FROM unnest(edited) f WHERE f <> ALL($3::text[]))
				  WHERE server_id = $1 AND device_id = $2`,
				[serverId, deviceId, change.reset]
			);
		return { old: old.values, now: (await readDetails(db, serverId, deviceId))! };
	});
	if (done) publishListChange();
	return done;
}
