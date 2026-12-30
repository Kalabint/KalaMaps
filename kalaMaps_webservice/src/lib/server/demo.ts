/**
 * The demo data: here its devices and the loader's job. The loader writes their archived
 * positions from demo/archive.xz (loader/demo_import.py); nothing here writes positions.
 */
import { kmQuery, kmTransaction } from '$lib/server/storage/kalamapsDb';
import { insertDevice, registerLock, serverId } from '$lib/server/osmand';
import { deleteDevice } from '$lib/server/devices';
import { DEMO_PEOPLE, demoDeviceId, type DemoState } from '$lib/shared/demo';

/** Of km_devices (alias d). */
const DEMO_SQL = `d.source = 'import' AND d.unique_id LIKE 'demo:%'`;

/** Adds the four and queues the loader's job; else the reason they cannot be. */
export async function loadDemo(userId: number): Promise<{ error: string } | null> {
	const sid = serverId();
	return kmTransaction(async (db) => {
		await registerLock(db, sid);
		const taken = await db.query(
			`SELECT EXISTS (SELECT 1 FROM km_devices) AS devices,
			        EXISTS (SELECT 1 FROM km_deleted_devices
			                 WHERE unique_id LIKE 'demo:%') AS removing`
		);
		if (taken.rows[0].devices) return { error: 'Demo data needs a KalaMaps without devices.' };
		// the loader takes the places along when the positions are gone
		if (taken.rows[0].removing)
			return { error: 'The demo data is still being removed. Try again in a moment.' };
		const ids: number[] = [];
		for (const p of DEMO_PEOPLE)
			ids.push(await insertDevice(db, sid, demoDeviceId(p.key), p.name, false, null, 'import'));
		// demo_devices, not device_ids: deleting one of the four must not cancel the others' load.
		// now: a load taken up again lays the weeks as before.
		await db.query(
			`INSERT INTO km_jobs (kind, params, requested_by) VALUES ('loader.demo', $1, $2)`,
			[JSON.stringify({ server_id: sid, demo_devices: ids, now: Date.now() }), userId]
		);
		return null;
	});
}

export async function demoState(): Promise<DemoState> {
	const r = await kmQuery<{
		devices: number;
		status: string | null;
		pct: number | null;
	}>(
		`SELECT (SELECT count(*) FROM km_devices d WHERE ${DEMO_SQL})::int AS devices,
		        j.status, (j.progress->>'pct')::float8 AS pct
		   FROM (SELECT 1) one
		   LEFT JOIN LATERAL (SELECT status, progress FROM km_jobs
		        WHERE kind = 'loader.demo' ORDER BY id DESC LIMIT 1) j ON true`
	);
	const { devices, status, pct } = r.rows[0];
	return {
		devices,
		loading: devices > 0 && (status === 'queued' || status === 'running'),
		pct: pct ?? 0,
		failed: devices > 0 && status === 'failed'
	};
}

/** Deletes the demo devices as any device is deleted; returns how many there were. */
export async function removeDemo(userId: number): Promise<number> {
	const r = await kmQuery<{ server_id: string; device_id: string }>(
		`SELECT server_id, device_id FROM km_devices d WHERE ${DEMO_SQL}`
	);
	for (const d of r.rows)
		await deleteDevice(d.server_id, Number(d.device_id), {
			id: userId
		});
	return r.rows.length;
}
