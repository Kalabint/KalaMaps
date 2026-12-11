import { statfs } from 'node:fs/promises';
import { kmQueryLong } from '$lib/server/storage/kalamapsDb';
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

// The container's root is the host's Docker filesystem, so this is the disk the
// database and images share.
export async function hostDisk(path = '/'): Promise<DiskUse | null> {
	try {
		const s = await statfs(path);
		return diskUse(Number(s.blocks), Number(s.bfree), Number(s.bavail), Number(s.bsize));
	} catch {
		return null;
	}
}

export async function storageUse(): Promise<StorageUse> {
	const [db, tables, disk] = await Promise.all([
		kmQueryLong<{ bytes: number }>(DB_SIZE_SQL),
		kmQueryLong<TableSizeRow>(TABLE_SIZES_SQL),
		hostDisk()
	]);
	return { dbBytes: db.rows[0].bytes, ...groupTables(tables.rows), disk };
}
