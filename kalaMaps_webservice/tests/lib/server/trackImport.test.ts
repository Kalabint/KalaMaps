/**
 * The import against a real database (KM_TEST_THROWAWAY_DB=1 with POSTGRES_HOST, _PORT,
 * _USER, _PASSWORD and a KM_DB of its own, which is created here and left to the caller to
 * drop). The webservice's own schema bootstrap makes the tables, the workers' SQL files the
 * two position tables.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { kmQuery } from '../../../src/lib/server/storage/kalamapsDb';
import { createImport, appendImport, finishImport } from '../../../src/lib/server/trackImport';
import { createPhone, ingest, parseQuery } from '../../../src/lib/server/osmand';
import { deleteDevice, listDevices, listPhones } from '../../../src/lib/server/devices';
import { latestPushPositions } from '../../../src/lib/shared/relayDb';
import { pushDeviceEntry } from '../../../src/lib/shared/pushRelay';
import type { ImportRow } from '../../../src/lib/shared/trackImport';

const run =
	process.env.KM_TEST_THROWAWAY_DB === '1' && /^kmi_/.test(process.env.KM_DB ?? '')
		? describe
		: describe.skip;

const T0 = Date.UTC(2020, 2, 1, 8);
const KEY = 'a'.repeat(16);
const row = (s: number, lat = 10): ImportRow => [T0 + s * 1000, lat, 20, 5, 90, 400, 3, 0];

/** Every row of the archive and of every device but `except`, as one text. */
async function others(except: number): Promise<string> {
	const out: unknown[] = [];
	for (const [table, col] of [
		['km_pruned', 'deviceid'],
		['km_positions', 'deviceid'],
		['km_devices', 'device_id']
	]) {
		const r = await kmQuery(
			`SELECT md5(coalesce(string_agg(t::text, ',' ORDER BY t::text), '')) AS h, count(*)::int AS n
			 FROM ${table} t WHERE ${col} <> $1`,
			[except]
		);
		out.push(r.rows[0]);
	}
	return JSON.stringify(out);
}

run('track import in the database', () => {
	let phone = 0;

	beforeAll(async () => {
		await kmQuery('CREATE EXTENSION IF NOT EXISTS postgis');
		for (const f of ['../loader/schema.sql', '../pruner/schema.sql'])
			await kmQuery(readFileSync(f, 'utf8'));
		// an existing device with input rows and an archive
		phone = (await createPhone('phone', 'test-phone'))!.deviceId;
		await ingest(...parseQuery({ id: 'test-phone', lat: '10', lon: '20', timestamp: '1700000000' }));
		await kmQuery(
			`INSERT INTO km_pruned (server_id, id, deviceid, fixtime, geom, speed, d_log2, t_log2)
			 VALUES ('osmand', 1, $1, '2023-01-01', ST_SetSRID(ST_MakePoint(20, 10), 4326), 1, 0, 0)`,
			[phone]
		);
	}, 60_000);

	it('makes one device of its own and writes nothing else', async () => {
		const before = await others(-1);
		const a = await createImport('old drives', KEY);
		expect(a.resumed).toBe(false);
		expect(a.deviceId).not.toBe(phone);
		const d = await kmQuery(
			'SELECT source, disabled, coverage_window, h3_enabled FROM km_devices WHERE device_id = $1',
			[a.deviceId]
		);
		expect(d.rows[0]).toEqual({
			source: 'import',
			disabled: false,
			coverage_window: null,
			h3_enabled: false
		});

		expect(await appendImport(a.deviceId, KEY, [row(0), row(1)])).toEqual({
			stored: 2,
			skipped: 0
		});
		// the same batch again, and a second create of the same files, add nothing
		expect(await appendImport(a.deviceId, KEY, [row(0), row(1)])).toEqual({
			stored: 0,
			skipped: 0
		});
		expect(await createImport('other name', KEY)).toMatchObject({
			deviceId: a.deviceId,
			resumed: true
		});
		const all = await others(a.deviceId);
		expect(all).toBe(before);
	});

	it('stores the values as pushed fixes are stored', async () => {
		const { deviceId } = await createImport('values', 'b'.repeat(16));
		await appendImport(deviceId, 'b'.repeat(16), [
			[T0 + 250, 10, 20, null, null, null, null, 0],
			[T0 + 1000, 10, 20, 3, 400, null, -1, 1]
		]);
		const r = await kmQuery(
			`SELECT id, fixtime::text, speed, course, altitude, accuracy, attributes, is_spike
			 FROM km_positions WHERE deviceid = $1 ORDER BY id`,
			[deviceId]
		);
		expect(r.rows[0]).toEqual({
			id: String(T0 + 250),
			fixtime: '2020-03-01 08:00:00.25',
			speed: null,
			course: null,
			altitude: null,
			accuracy: null,
			attributes: '{}',
			is_spike: null
		});
		expect(r.rows[1]).toMatchObject({ speed: 3, accuracy: null, attributes: '{"speedDerived":true}' });
	});

	it('skips rows that cannot be', async () => {
		const { deviceId } = await createImport('bad', 'c'.repeat(16));
		const bad = [
			row(0, 91),
			[0, 10, 20, 0, 0, 0, 0, 0],
			[Date.now() + 10 * 86_400_000, 10, 20, 0, 0, 0, 0, 0],
			[T0, 0, 0, 0, 0, 0, 0, 0],
			[T0 + 0.5, 10, 20, 0, 0, 0, 0, 0],
			['x'],
			null
		];
		expect(await appendImport(deviceId, 'c'.repeat(16), bad)).toEqual({
			stored: 0,
			skipped: bad.length
		});
	});

	it('takes no batch for another device, other files or after the finish', async () => {
		const key = 'd'.repeat(16);
		const { deviceId } = await createImport('closed', key);
		const before = await others(deviceId);
		expect(await appendImport(phone, key, [row(0)])).toBe('missing');
		expect(await finishImport(phone, key)).toBe('missing');
		expect(await appendImport(deviceId, 'e'.repeat(16), [row(0)])).toBe('closed');

		await kmQuery('UPDATE km_devices SET disabled = true WHERE device_id = $1', [deviceId]);
		expect(await appendImport(deviceId, key, [row(0)])).toBe('closed');
		await kmQuery('UPDATE km_devices SET disabled = false WHERE device_id = $1', [deviceId]);

		expect(await finishImport(deviceId, key)).toMatchObject({ deviceId });
		expect(await appendImport(deviceId, key, [row(0)])).toBe('closed');
		// nothing of the refused calls was written
		expect(await others(deviceId)).toBe(before);
		const n = await kmQuery('SELECT 1 FROM km_positions WHERE deviceid = $1', [deviceId]);
		expect(n.rowCount).toBe(0);
		// the same files once more are a device of their own
		expect((await createImport('again', key)).deviceId).not.toBe(deviceId);
	});

	it('is no phone, takes nothing from the OsmAnd route and is neither online nor offline', async () => {
		const key = 'f'.repeat(16);
		const { deviceId } = await createImport('quiet', key);
		await appendImport(deviceId, key, [row(0)]);
		expect((await listPhones()).map((d) => d.id)).toEqual([phone]);
		expect((await listDevices()).find((d) => d.id === deviceId)?.uniqueId).toBeUndefined();
		const uid = `import:${key}`;
		expect(await ingest(...parseQuery({ id: uid, lat: '11', lon: '21' }))).toBe('unknown');
		const latest = (await latestPushPositions()).find((r) => r.deviceId === deviceId)!;
		expect(pushDeviceEntry(latest, T0).status).toBe('unknown');
	});

	it('is deletable, and its id is not given out again', async () => {
		const key = '1'.repeat(16);
		const { serverId, deviceId } = await createImport('gone', key);
		await appendImport(deviceId, key, [row(0)]);
		const before = await others(deviceId);
		expect((await deleteDevice(serverId, deviceId, { id: null }))?.source).toBe('import');
		expect(await appendImport(deviceId, key, [row(1)])).toBe('missing');
		// the delete leaves the purge to the loader, and touches nothing of another device
		expect(await others(deviceId)).toBe(before);
		expect((await createImport('next', key)).deviceId).toBeGreaterThan(deviceId);
	});
});
