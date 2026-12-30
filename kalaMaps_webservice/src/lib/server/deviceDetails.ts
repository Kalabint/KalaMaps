/**
 * Changes made in KalaMaps to a device's details (lib/shared/deviceFields.ts). The Traccar
 * sync (devices.ts) leaves the fields recorded in attributes.edited alone.
 */
import type pg from 'pg';
import { kmTransaction } from '$lib/server/storage/kalamapsDb';
import { DEVICE_FIELDS, type DeviceFieldKey, type DeviceValues } from '$lib/shared/deviceFields';
import { publishListChange } from '$lib/shared/pushBus';

/** `attributes` as stored: the listed fields, `edited`, and whatever else is in it. */
type Attributes = Record<string, unknown> & { edited?: DeviceFieldKey[] };

interface Row {
	source: string;
	name: string;
	attributes: Attributes;
}

async function readRow(
	db: pg.PoolClient,
	serverId: string,
	deviceId: number,
	lock = ''
): Promise<Row | undefined> {
	const r = await db.query<Row>(
		`SELECT source, name, attributes FROM km_devices WHERE server_id = $1 AND device_id = $2 ${lock}`,
		[serverId, deviceId]
	);
	return r.rows[0];
}

/** Writes a locked row back; an empty `edited` has no key. */
async function writeRow(
	db: pg.PoolClient,
	serverId: string,
	deviceId: number,
	{ name, attributes }: Row
): Promise<void> {
	if (!attributes.edited?.length) delete attributes.edited;
	await db.query(
		'UPDATE km_devices SET name = $3, attributes = $4 WHERE server_id = $1 AND device_id = $2',
		[serverId, deviceId, name, attributes]
	);
}

/** The one writer of values set here: a changed field of a synced device is recorded. */
export async function writeDeviceFields(
	db: pg.PoolClient,
	serverId: string,
	deviceId: number,
	values: DeviceValues
): Promise<void> {
	const keys = DEVICE_FIELDS.map((f) => f.key).filter((k) => values[k] !== undefined);
	if (keys.length === 0) return;
	const row = await readRow(db, serverId, deviceId, 'FOR UPDATE');
	if (!row) return;
	const next = { ...row, attributes: { ...row.attributes } };
	const changed = keys.filter((k) => {
		const value = values[k] || null;
		if (value === ((k === 'name' ? row.name : row.attributes[k]) ?? null)) return false;
		if (k === 'name') next.name = value!;
		else if (value === null) delete next.attributes[k];
		else next.attributes[k] = value;
		return true;
	});
	if (!changed.length) return;
	if (row.source === 'traccar')
		next.attributes.edited = [...new Set([...(row.attributes.edited ?? []), ...changed])].sort();
	await writeRow(db, serverId, deviceId, next);
}

export interface StoredDetails {
	source: string;
	values: DeviceValues;
	edited: DeviceFieldKey[];
}

/** The listed fields alone: `attributes` as a whole stays on the server. */
const detailsOf = ({ source, name, attributes }: Row): StoredDetails => ({
	source,
	edited: attributes.edited ?? [],
	values: Object.fromEntries(
		DEVICE_FIELDS.map((f) => [f.key, f.key === 'name' ? name : (attributes[f.key] ?? null)])
	)
});

async function readDetails(
	db: pg.PoolClient,
	serverId: string,
	deviceId: number,
	lock = ''
): Promise<StoredDetails | null> {
	const row = await readRow(db, serverId, deviceId, lock);
	return row ? detailsOf(row) : null;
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
		if (change.reset.length) {
			const row = (await readRow(db, serverId, deviceId))!;
			row.attributes.edited = row.attributes.edited?.filter((f) => !change.reset.includes(f));
			await writeRow(db, serverId, deviceId, row);
		}
		return { old: old.values, now: (await readDetails(db, serverId, deviceId))! };
	});
	if (done) publishListChange();
	return done;
}
