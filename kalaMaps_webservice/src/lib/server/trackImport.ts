/**
 * Track files to import: stored in km_file_import for the loader, which parses them and
 * writes km_positions (loader/track_import.py). Here only size and kind are checked;
 * nothing writes positions.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createGunzip, gunzipSync } from 'node:zlib';
import { Readable } from 'node:stream';
import { kmQuery, kmTransaction } from '$lib/server/storage/kalamapsDb';
import { insertDevice, registerLock, serverId } from '$lib/server/osmand';
import {
	importDeviceId,
	MAX_FILE_BYTES,
	MAX_GZIP_BYTES,
	type FileAction,
	type FileContent,
	type FileStatus,
	type ImportFile
} from '$lib/shared/trackImport';

export type Refused = { error: string; status: 400 | 404 | 409 | 413 };
const refused = (status: Refused['status'], error: string): Refused => ({ status, error });
const missing = refused(404, 'This file is not in the list any more');

/** A new device for imported files (source 'import', coverage "all"). */
export async function createImportDevice(
	name: string
): Promise<{ serverId: string; deviceId: number }> {
	const sid = serverId();
	return kmTransaction(async (db) => {
		await registerLock(db, sid);
		const uid = importDeviceId(randomBytes(8).toString('hex'));
		const deviceId = await insertDevice(db, sid, uid, name, false, null, 'import');
		return { serverId: sid, deviceId };
	});
}

/** Opens an upload of a file for a device; its pieces follow. */
export async function startUpload(
	device: { serverId: string; deviceId: number },
	name: string,
	userId: number | null
): Promise<number | Refused> {
	// uploads nobody finished
	await kmQuery(
		`DELETE FROM km_file_import WHERE status = 'uploading' AND updated_at < now() - interval '1 day'`
	);
	const r = await kmQuery<{ id: string }>(
		`INSERT INTO km_file_import (server_id, deviceid, name, uploaded_by)
		 SELECT server_id, device_id, $3, $4 FROM km_devices WHERE server_id = $1 AND device_id = $2
		 RETURNING id`,
		[device.serverId, device.deviceId, name, userId]
	);
	return r.rows.length ? Number(r.rows[0].id) : refused(404, 'This device no longer exists');
}

/** One piece of the gzipped file, at its byte offset. Repeating it changes nothing. */
export async function addPiece(id: number, at: number, data: Buffer): Promise<true | Refused> {
	if (at + data.length > MAX_GZIP_BYTES) return refused(413, 'The file is too large.');
	const r = await kmQuery(
		`INSERT INTO km_file_import_pieces (file_id, at, data)
		 SELECT id, $2, $3 FROM km_file_import WHERE id = $1 AND status = 'uploading'
		 ON CONFLICT (file_id, at) DO UPDATE SET data = EXCLUDED.data`,
		[id, at, data]
	);
	return r.rowCount ? true : missing;
}

/** Which of the loader's formats the first bytes look like, or null. */
export function fileKind(head: Buffer): 'gpx' | 'json' | null {
	const utf16 = (head[0] === 0xff && head[1] === 0xfe) || (head[0] === 0xfe && head[1] === 0xff);
	const text = utf16
		? new TextDecoder(head[0] === 0xff ? 'utf-16le' : 'utf-16be').decode(head)
		: head.toString('utf8').replace(/^\uFEFF/, '');
	const start = text.trimStart();
	if (start.startsWith('{') || start.startsWith('[')) return 'json';
	return start.startsWith('<') && start.includes('<gpx') ? 'gpx' : null;
}

/** Size, sha256 and first bytes of what a gzip holds; null when it is broken or too large. */
export async function unpacked(
	gz: Buffer
): Promise<{ size: number; sha256: string; head: Buffer } | null> {
	const hash = createHash('sha256');
	let size = 0;
	let head = Buffer.alloc(0);
	const out = createGunzip();
	Readable.from([gz]).pipe(out);
	try {
		for await (const chunk of out as AsyncIterable<Buffer>) {
			size += chunk.length;
			if (size > MAX_FILE_BYTES) return null;
			if (head.length < 4096) head = Buffer.concat([head, chunk.subarray(0, 4096 - head.length)]);
			hash.update(chunk);
		}
	} catch {
		return null;
	}
	return { size, sha256: hash.digest('hex'), head };
}

/**
 * Puts the pieces together and hands the file to the loader. The same file for the same
 * device is a no-op: the upload goes, the row that is there stays (`duplicate`).
 */
export async function finishUpload(
	id: number
): Promise<Refused | { id: number; duplicate: boolean }> {
	return kmTransaction(async (db) => {
		const row = (
			await db.query(
				`SELECT server_id, deviceid FROM km_file_import
				 WHERE id = $1 AND status = 'uploading' FOR UPDATE`,
				[id]
			)
		).rows[0] as { server_id: string; deviceid: string } | undefined;
		if (!row) return missing;
		const gz = (
			await db.query(
				`SELECT string_agg(data, ''::bytea ORDER BY at) AS file
				   FROM km_file_import_pieces WHERE file_id = $1`,
				[id]
			)
		).rows[0] as { file: Buffer | null };
		const found = gz.file ? await unpacked(gz.file) : null;
		const kind = found && fileKind(found.head);
		const drop = () => db.query('DELETE FROM km_file_import WHERE id = $1', [id]);
		if (!found || !kind) {
			await drop();
			return refused(
				400,
				found
					? 'Not a GPX, GeoJSON or Google Timeline file.'
					: 'The file did not arrive whole, or it is too large.'
			);
		}
		const same = (
			await db.query(
				`SELECT id FROM km_file_import
				 WHERE server_id = $1 AND deviceid = $2 AND sha256 = $3 FOR UPDATE`,
				[row.server_id, row.deviceid, found.sha256]
			)
		).rows[0] as { id: string } | undefined;
		if (same) {
			await drop();
			// a failed or taken out file is worked again, any other stays as it is
			const again = await db.query(
				`UPDATE km_file_import SET status = 'stored', attempts = 0, error = NULL,
				        updated_at = now()
				 WHERE id = $1 AND status IN ('failed', 'removed')`,
				[same.id]
			);
			return { id: Number(same.id), duplicate: !again.rowCount };
		}
		await db.query(
			`UPDATE km_file_import SET file = $2, size = $3, stored_size = $4, sha256 = $5,
			        kind = $6, status = 'stored', updated_at = now()
			 WHERE id = $1`,
			[id, gz.file, found.size, gz.file!.length, found.sha256, kind]
		);
		await db.query('DELETE FROM km_file_import_pieces WHERE file_id = $1', [id]);
		return { id, duplicate: false };
	});
}

/** The stored file as it was chosen, for the download; null when there is none. */
export async function originalFile(id: number): Promise<{ name: string; data: Buffer } | null> {
	const r = await kmQuery<{ name: string; file: Buffer }>(
		// kind 'demo' until the loader has made the file (demo.ts)
		`SELECT name, file FROM km_file_import
		  WHERE id = $1 AND status <> 'uploading' AND kind IS DISTINCT FROM 'demo'`,
		[id]
	);
	const row = r.rows[0];
	return row ? { name: row.name, data: gunzipSync(row.file) } : null;
}

/** What the user says to a file. The loader acts on the status that follows. */
const ACTIONS: Record<Exclude<FileAction, 'discard'>, { to: FileStatus; when: string }> = {
	go: { to: 'go', when: `status IN ('checked', 'removed')` },
	retry: { to: 'stored', when: `status = 'failed'` },
	remove: { to: 'remove', when: `status IN ('loaded', 'failed') AND first_fix IS NOT NULL` }
};

export async function act(id: number, action: FileAction): Promise<true | Refused> {
	const r =
		action === 'discard'
			? // a file with rows in km_positions stays: it is what takes them out again
				await kmQuery(
					`DELETE FROM km_file_import WHERE id = $1
					   AND (status = 'removed' OR (first_fix IS NULL
					        AND status IN ('uploading', 'stored', 'checked', 'failed')))`,
					[id]
				)
			: await kmQuery(
					`UPDATE km_file_import SET status = $2, attempts = 0, error = NULL, updated_at = now()
					 WHERE id = $1 AND ${ACTIONS[action].when}`,
					[id, ACTIONS[action].to]
				);
	return r.rowCount ? true : refused(409, 'The file has moved on since the list was read.');
}

/** Every import file, newest first: metadata only, never the file. */
export async function listFiles(): Promise<ImportFile[]> {
	const r = await kmQuery<Record<string, unknown>>(
		`SELECT f.id, f.server_id, f.deviceid, d.name AS device_name, f.name, f.kind, f.size,
		        f.stored_size, f.status, f.progress, f.error, f.content,
		        f.first_fix IS NOT NULL AS loaded, u.username,
		        extract(epoch FROM f.created_at) * 1000 AS created,
		        extract(epoch FROM f.started_at) * 1000 AS started,
		        extract(epoch FROM f.finished_at) * 1000 AS finished
		   FROM km_file_import f
		   LEFT JOIN km_devices d ON d.server_id = f.server_id AND d.device_id = f.deviceid
		   LEFT JOIN km_users u ON u.id = f.uploaded_by
		  WHERE f.status <> 'uploading'
		  ORDER BY f.id DESC`
	);
	const ms = (v: unknown) => (v == null ? null : Number(v));
	return r.rows.map((x) => ({
		id: Number(x.id),
		serverId: x.server_id as string,
		deviceId: Number(x.deviceid),
		deviceName: (x.device_name as string | null) ?? '',
		name: x.name as string,
		kind: x.kind as string | null,
		size: Number(x.size),
		storedSize: Number(x.stored_size),
		status: x.status as FileStatus,
		progress: Number(x.progress),
		error: x.error as string | null,
		content: x.content as FileContent,
		loaded: x.loaded === true,
		createdAt: Number(x.created),
		startedAt: ms(x.started),
		finishedAt: ms(x.finished),
		uploadedBy: x.username as string | null
	}));
}
