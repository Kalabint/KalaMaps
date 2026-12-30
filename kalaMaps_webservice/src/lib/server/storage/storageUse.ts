import { kmQueryLong, kmTransaction } from '$lib/server/storage/kalamapsDb';
import { logger } from '$lib/logger';
import {
	diskUse,
	groupTables,
	type DiskUse,
	type StorageUse,
	type TableSizeRow
} from '$lib/utils/storageUse';

// One catalog query: no COUNT(*), no scans. reltuples is the planner estimate (-1 when
// the table has never been vacuumed or analysed, mapped to null by groupTables).
export const TABLE_SIZES_SQL = `
SELECT c.relname AS name,
       pg_total_relation_size(c.oid)::float8 AS total_bytes,
       pg_relation_size(c.oid)::float8 AS table_bytes,
       c.reltuples::float8 AS rows_est
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'm')`;

export const DB_SIZE_SQL = 'SELECT pg_database_size(current_database())::float8 AS bytes';

// The database's data directory can lie on another disk than anything this container
// sees, so the database has to say it: its server runs COPY's program in that directory.
// A constant command with nothing put into it; the role needs pg_execute_server_program.
export const DF_SQL = "COPY km_df FROM PROGRAM 'df -Pk .'";

/** How long an answer stands: the page asks again by itself, and each read is a process. */
const DISK_TTL_MS = 60_000;

// POSIX df, 1024-byte blocks, read from the end: the file system's name can hold blanks.
const DF_LINE = /\s(\d+)\s+(\d+)\s+(\d+)\s+\d+%\s+\/.*$/;

export function parseDf(lines: string[]): DiskUse | null {
	for (const line of lines) {
		const m = DF_LINE.exec(line);
		if (!m) continue;
		const [size, used, free] = m.slice(1).map(Number);
		return size > 0 ? diskUse(size, size - used, free, 1024) : null;
	}
	return null;
}

let diskLogged = false;
/** No meter rather than another disk's: said once, not at every refresh. */
function noDisk(reason: string): null {
	if (!diskLogged) logger.warn('database disk unknown, no meter', { reason });
	diskLogged = true;
	return null;
}

async function readDisk(): Promise<DiskUse | null> {
	try {
		const lines = await kmTransaction(async (client) => {
			await client.query('CREATE TEMP TABLE km_df (line text) ON COMMIT DROP');
			await client.query(DF_SQL);
			return (await client.query<{ line: string }>('SELECT line FROM km_df')).rows;
		});
		return parseDf(lines.map((r) => r.line)) ?? noDisk('df answered in an unknown form');
	} catch (err) {
		return noDisk(err instanceof Error ? err.message : String(err));
	}
}

let disk: { at: number; use: Promise<DiskUse | null> } | null = null;

export function databaseDisk(): Promise<DiskUse | null> {
	if (!disk || Date.now() - disk.at >= DISK_TTL_MS) disk = { at: Date.now(), use: readDisk() };
	return disk.use;
}

export async function storageUse(): Promise<StorageUse> {
	const [db, tables, onDisk] = await Promise.all([
		kmQueryLong<{ bytes: number }>(DB_SIZE_SQL),
		kmQueryLong<TableSizeRow>(TABLE_SIZES_SQL),
		databaseDisk()
	]);
	return { dbBytes: db.rows[0].bytes, ...groupTables(tables.rows), disk: onDisk };
}
