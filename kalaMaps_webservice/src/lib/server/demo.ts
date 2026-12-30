/**
 * The demo data: here its devices and their files' rows. The loader makes each file from
 * demo/people and imports it (loader/demo_import.py); nothing here writes positions.
 */
import { kmQuery, kmTransaction } from '$lib/server/storage/kalamapsDb';
import { insertDevice, registerLock, serverId } from '$lib/server/osmand';
import { deleteDevice } from '$lib/server/devices';
import { DEMO_LOAD_ORDER, DEMO_PEOPLE, demoDeviceId, type DemoState } from '$lib/shared/demo';
import { WORKING } from '$lib/shared/trackImport';

/** Of km_devices (alias d). */
const DEMO_SQL = `d.source = 'import' AND d.unique_id LIKE 'demo:%'`;

/** Adds the four and hands their files to the loader; else the reason they cannot be. */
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
		const ids = new Map<string, number>();
		for (const p of DEMO_PEOPLE)
			ids.set(
				p.key,
				await insertDevice(db, sid, demoDeviceId(p.key), p.name, false, null, 'import')
			);
		// the loader claims the files by their row id
		// 'go': a new device has nothing a check could compare the file with
		for (const key of DEMO_LOAD_ORDER)
			await db.query(
				`INSERT INTO km_file_import (server_id, deviceid, name, kind, status, uploaded_by)
				 VALUES ($1, $2, $3, 'demo', 'go', $4)`,
				[sid, ids.get(key), `${key}.gpx`, userId]
			);
		return null;
	});
}

export async function demoState(): Promise<DemoState> {
	const r = await kmQuery<{
		devices: number;
		ready: number;
		working: boolean;
		failed: boolean;
	}>(
		`WITH demo AS (SELECT server_id, device_id, h3_enabled FROM km_devices d WHERE ${DEMO_SQL}),
		      file AS (SELECT f.status FROM km_file_import f
		                 JOIN demo ON demo.server_id = f.server_id AND demo.device_id = f.deviceid),
		      job AS (SELECT status FROM km_jobs
		               WHERE kind = 'pruner.backfill' AND params->>'statistics' = 'true')
		 SELECT (SELECT count(*) FROM demo)::int AS devices,
		        (SELECT count(*) FROM demo WHERE h3_enabled)::int AS ready,
		        (EXISTS (SELECT 1 FROM file WHERE status = ANY($1))
		          OR EXISTS (SELECT 1 FROM job WHERE status IN ('queued', 'running'))) AS working,
		        (EXISTS (SELECT 1 FROM file WHERE status = 'failed')
		          OR EXISTS (SELECT 1 FROM job WHERE status = 'failed')) AS failed`,
		[[...WORKING]]
	);
	const x = r.rows[0];
	return {
		devices: x.devices,
		ready: x.ready,
		loading: x.devices > 0 && x.working,
		failed: x.devices > 0 && x.failed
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
