import type pg from 'pg';
import { kmTransaction } from '$lib/server/storage/kalamapsDb';
import { insertDevice, insertFixes, registerLock, serverId, type Fix } from '$lib/server/osmand';
import { doneImportId, openImportId, rejectFix, type ImportRow } from '$lib/shared/trackImport';

/**
 * Tracks from files. One import is one device of its own (source 'import', coverage
 * "all"), so it can only ever add rows nobody else has: the pruner walks forward and
 * km_pruned is the archive, so older rows under an existing device would need a refill.
 * Nothing here writes km_pruned or another device.
 */

export interface ImportDevice {
	serverId: string;
	deviceId: number;
}

async function openDevice(db: pg.PoolClient, sid: string, key: string): Promise<number | null> {
	const r = await db.query(
		`SELECT device_id FROM km_devices WHERE server_id = $1 AND unique_id = $2 AND source = 'import'`,
		[sid, openImportId(key)]
	);
	return r.rows.length ? Number((r.rows[0] as { device_id: string }).device_id) : null;
}

/**
 * The device for the files named by `key`: the unfinished one of the same files, so an
 * interrupted import goes on where it stopped, else a new one.
 */
export async function createImport(
	name: string,
	key: string
): Promise<ImportDevice & { resumed: boolean }> {
	const sid = serverId();
	return kmTransaction(async (db) => {
		await registerLock(db, sid);
		const open = await openDevice(db, sid, key);
		if (open !== null) return { serverId: sid, deviceId: open, resumed: true };
		const deviceId = await insertDevice(db, sid, openImportId(key), name, false, null, 'import');
		return { serverId: sid, deviceId, resumed: false };
	});
}

/** A wire row as a fix, or null when it is not one worth storing. */
export function importFix(row: unknown, now: number): Fix | null {
	if (!Array.isArray(row) || row.length !== 8) return null;
	const [ms, lat, lon, speed, course, altitude, accuracy, derived] = row as ImportRow;
	if (!Number.isInteger(ms) || typeof lat !== 'number' || typeof lon !== 'number') return null;
	if (rejectFix(ms, lat, lon, now)) return null;
	const value = (v: unknown): number | null =>
		typeof v === 'number' && Number.isFinite(v) ? v : null;
	const atLeastZero = (v: unknown): number | null => {
		const x = value(v);
		return x !== null && x >= 0 ? x : null;
	};
	return {
		ms,
		lat,
		lon,
		speed: atLeastZero(speed),
		course: atLeastZero(course),
		altitude: value(altitude),
		accuracy: atLeastZero(accuracy),
		attributes: derived === 1 ? { speedDerived: true } : {}
	};
}

/**
 * Why a batch or a finish is refused: 'missing' = not an imported device, 'closed' = its
 * import is finished, belongs to other files, or the device is switched off (the loader
 * deletes the input rows of a device that is off).
 */
export type Refused = 'missing' | 'closed';

/** Locks the import's device row against a delete for the length of the transaction. */
async function lockOpen(
	db: pg.PoolClient,
	sid: string,
	deviceId: number,
	key: string
): Promise<Refused | null> {
	const r = await db.query(
		`SELECT unique_id, disabled FROM km_devices
		 WHERE server_id = $1 AND device_id = $2 AND source = 'import' FOR UPDATE`,
		[sid, deviceId]
	);
	const row = r.rows[0] as { unique_id: string; disabled: boolean } | undefined;
	if (!row) return 'missing';
	return row.unique_id !== openImportId(key) || row.disabled ? 'closed' : null;
}

export async function appendImport(
	deviceId: number,
	key: string,
	rows: unknown[],
	now: number = Date.now()
): Promise<Refused | { stored: number; skipped: number }> {
	const sid = serverId();
	const fixes = rows.map((r) => importFix(r, now)).filter((f): f is Fix => f !== null);
	return kmTransaction(async (db) => {
		const refused = await lockOpen(db, sid, deviceId, key);
		if (refused) return refused;
		const stored = fixes.length ? await insertFixes(db, sid, deviceId, fixes) : 0;
		return { stored, skipped: rows.length - fixes.length };
	});
}

/** Closes the import: no batch is taken for this device afterwards. */
export async function finishImport(deviceId: number, key: string): Promise<Refused | ImportDevice> {
	const sid = serverId();
	return kmTransaction(async (db) => {
		const refused = await lockOpen(db, sid, deviceId, key);
		if (refused) return refused;
		await db.query('UPDATE km_devices SET unique_id = $3 WHERE server_id = $1 AND device_id = $2', [
			sid,
			deviceId,
			doneImportId(key)
		]);
		return { serverId: sid, deviceId };
	});
}
