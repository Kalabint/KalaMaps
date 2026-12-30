/**
 * The demo data: here its devices and the loader's job. The loader writes their archived
 * positions from demo/archive.xz (loader/demo_import.py); nothing here writes positions.
 * What the taxis send from then on is demoTaxi.ts.
 */
import { kmQuery, kmTransaction } from '$lib/server/storage/kalamapsDb';
import { insertDevice, registerLock, serverId } from '$lib/server/osmand';
import { coverageWindowDays, deleteDevice } from '$lib/server/devices';
import { startDemoTaxi, stopDemoTaxi } from '$lib/server/demoTaxi';
import { DEMO_PEOPLE, DEMO_TAXIS, demoDeviceId, type DemoState } from '$lib/shared/demo';

/** Of km_devices (alias d). */
const DEMO_SQL = `(d.source = 'import' AND d.unique_id LIKE 'demo:%'
	OR d.source = 'osmand'
	AND d.unique_id IN (${DEMO_TAXIS.map((t) => `'${demoDeviceId(t.key)}'`).join()}))`;

/**
 * How far the loader is while it writes the demo data, '' otherwise: what is drawn from the
 * archive meanwhile holds a part of it. loadDemo sets it and the page's polling of demoState
 * keeps it, so that no tile needs a query for it.
 */
let writing = '';

/** The Cache-Control of an answer drawn from the archive: a part is kept by nobody. */
export const archiveCacheControl = (): string => (writing ? 'no-store' : 'private, max-age=3600');

/** For the keys of the server's own caches, so that a part is not served for the whole. */
export const writingStamp = (): string => writing;

/** Adds the four and the two taxis and queues the loader's job; else the reason they cannot be. */
export async function loadDemo(userId: number): Promise<{ error: string } | null> {
	const sid = serverId();
	const days = await coverageWindowDays(); // before the lock, as createPhone does
	const refused = await kmTransaction(async (db) => {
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
		for (const t of DEMO_TAXIS)
			ids.push(await insertDevice(db, sid, demoDeviceId(t.key), t.name, false, days));
		// demo_devices, not device_ids: deleting one of them must not cancel the others' load.
		// now: a load taken up again lays the weeks as before.
		await db.query(
			`INSERT INTO km_jobs (kind, params, requested_by) VALUES ('loader.demo', $1, $2)`,
			[JSON.stringify({ server_id: sid, demo_devices: ids, now: Date.now() }), userId]
		);
		return null;
	});
	if (!refused) {
		writing = '0';
		startDemoTaxi(); // sends once the job is done
	}
	return refused;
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
	const loading = devices > 0 && (status === 'queued' || status === 'running');
	writing = loading ? String(pct ?? 0) : '';
	return {
		devices,
		loading,
		pct: pct ?? 0,
		failed: devices > 0 && status === 'failed'
	};
}

/** Deletes the demo devices as any device is deleted; returns how many there were. */
export async function removeDemo(userId: number): Promise<number> {
	stopDemoTaxi();
	const r = await kmQuery<{ server_id: string; device_id: string }>(
		`SELECT server_id, device_id FROM km_devices d WHERE ${DEMO_SQL}`
	);
	for (const d of r.rows)
		await deleteDevice(d.server_id, Number(d.device_id), {
			id: userId
		});
	writing = '';
	return r.rows.length;
}
