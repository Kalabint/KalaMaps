/**
 * The stored import files against a real database (KM_TEST_THROWAWAY_DB=1 with
 * POSTGRES_HOST, _PORT, _USER, _PASSWORD and a KM_DB of its own, which is created here and
 * left to the caller to drop). The webservice's own schema bootstrap makes the tables.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { gzipSync } from 'node:zlib';
import { kmQuery } from '../../../src/lib/server/storage/kalamapsDb';
import {
	act,
	addPiece,
	createImportDevice,
	finishUpload,
	listFiles,
	originalFile,
	startUpload
} from '../../../src/lib/server/trackImport';
import { listDevices } from '../../../src/lib/server/devices';

const run =
	process.env.KM_TEST_THROWAWAY_DB === '1' && /^kmi_/.test(process.env.KM_DB ?? '')
		? describe
		: describe.skip;

const GPX = Buffer.from(
	'<?xml version="1.0"?><gpx version="1.1"><trk><trkseg>' +
		'<trkpt lat="10" lon="20"><time>2024-05-01T10:00:00Z</time></trkpt>' +
		'</trkseg></trk></gpx>'
);

run('import files in the database', () => {
	let device: { serverId: string; deviceId: number };

	/** Sends `data` in two pieces and finishes. */
	async function send(data: Buffer, name = 'a.gpx') {
		const id = (await startUpload(device, name, null)) as number;
		const gz = gzipSync(data);
		const half = Math.ceil(gz.length / 2);
		await addPiece(id, half, gz.subarray(half));
		await addPiece(id, 0, gz.subarray(0, half));
		await addPiece(id, 0, gz.subarray(0, half));
		return finishUpload(id);
	}

	const status = async (id: number, to: string, more = '') =>
		kmQuery(`UPDATE km_file_import SET status = $2 ${more} WHERE id = $1`, [id, to]);

	beforeAll(async () => {
		device = await createImportDevice('Rides');
	}, 60_000);

	it('hides the bookkeeping identifier of the new device', async () => {
		const [d] = await listDevices();
		expect(d.name).toBe('Rides');
		expect(d.uniqueId).toBeUndefined();
	});

	it('stores a file whole, lists its metadata and gives it back', async () => {
		const r = await send(GPX);
		expect(r).toMatchObject({ duplicate: false });
		const [f] = await listFiles();
		expect(f).toMatchObject({ name: 'a.gpx', kind: 'gpx', status: 'stored', size: GPX.length });
		expect(f.storedSize).toBe(gzipSync(GPX).length);
		expect('file' in f).toBe(false);
		expect((await originalFile(f.id))!.data.equals(GPX)).toBe(true);
		const pieces = await kmQuery('SELECT 1 FROM km_file_import_pieces');
		expect(pieces.rowCount).toBe(0);
	});

	it('keeps one row per file and device', async () => {
		const [f] = await listFiles();
		expect(await send(GPX, 'b.gpx')).toEqual({ id: f.id, duplicate: true });
		await status(f.id, 'removed');
		expect(await send(GPX)).toEqual({ id: f.id, duplicate: false });
		expect((await listFiles()).map((x) => x.status)).toEqual(['stored']);
	});

	it('refuses what is not a track file', async () => {
		expect(await send(Buffer.from('hello'))).toMatchObject({ status: 400 });
		expect(await listFiles()).toHaveLength(1);
	});

	it('takes only the steps the status allows, and keeps a file that has rows', async () => {
		const [{ id }] = await listFiles();
		expect(await act(id, 'go')).toMatchObject({ status: 409 });
		await status(id, 'checked');
		expect(await act(id, 'go')).toBe(true);
		await status(id, 'loaded', `, first_fix = now(), last_fix = now()`);
		expect(await act(id, 'discard')).toMatchObject({ status: 409 });
		expect(await act(id, 'remove')).toBe(true);
		await status(id, 'removed');
		expect(await act(id, 'discard')).toBe(true);
		expect(await listFiles()).toHaveLength(0);
	});

	it('drops the files with their device', async () => {
		await send(GPX);
		await kmQuery('DELETE FROM km_devices WHERE server_id = $1 AND device_id = $2', [
			device.serverId,
			device.deviceId
		]);
		expect(await listFiles()).toHaveLength(0);
	});
});
