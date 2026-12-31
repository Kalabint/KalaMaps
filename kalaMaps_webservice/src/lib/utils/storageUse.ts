// Storage-use grouping for Settings > System. Pure: the catalog rows and the disk
// numbers come from $lib/server/storage/storageUse.ts.

/**
 * Tables the services create in their schema files (loader, pruner, fuposta, webservice).
 * Everything else in the public schema is a bench, snapshot or test table.
 * tests/lib/utils/storageUse.test.ts derives this list from the schema files and fails
 * on drift, so a new core table has to be added here.
 */
export const CORE_TABLES: readonly string[] = [
	'km_positions',
	'km_loader_state',
	'km_pruned',
	'km_pruner_state',
	'km_kept_days',
	'km_tiers',
	'km_device_hour_cells',
	'km_h3_todo',
	'km_h3_todo_episode',
	'km_h3_jumps',
	'km_h3_prep',
	'km_h3_todo_failed',
	'km_h3_stats',
	'km_h3_agg',
	'km_h3_agg_all',
	'km_h3_agg_by_dir',
	'km_h3_agg_by_hour',
	'system_cursors',
	'km_users',
	'km_audit',
	'km_sessions',
	'km_api_keys',
	'km_share_tokens',
	'km_user_places',
	'km_dismissed_places',
	'km_file_import',
	'km_file_import_pieces',
	'km_devices',
	'km_device_access',
	'km_deleted_devices',
	'km_deleted_users',
	'km_settings',
	'km_connections',
	'km_jobs',
	'km_workers'
];

export interface TableSizeRow {
	name: string;
	total_bytes: number;
	table_bytes: number;
	rows_est: number | null;
}

export interface TableSize {
	name: string;
	totalBytes: number;
	tableBytes: number;
	indexBytes: number;
	/** reltuples estimate; null when the table was never analysed (reltuples < 0). */
	rowsEst: number | null;
}

export interface StorageGroups {
	core: TableSize[];
	other: TableSize[];
	coreBytes: number;
	otherBytes: number;
}

export interface DiskUse {
	sizeBytes: number;
	usedBytes: number;
	freeBytes: number;
	usedPct: number;
}

export interface StorageUse extends StorageGroups {
	dbBytes: number;
	disk: DiskUse | null;
}

const bySize = (a: TableSize, b: TableSize) =>
	b.totalBytes - a.totalBytes || a.name.localeCompare(b.name);

export function groupTables(
	rows: TableSizeRow[],
	core: readonly string[] = CORE_TABLES
): StorageGroups {
	const coreSet = new Set(core);
	const tables: TableSize[] = rows.map((r) => ({
		name: r.name,
		totalBytes: r.total_bytes,
		tableBytes: r.table_bytes,
		indexBytes: Math.max(0, r.total_bytes - r.table_bytes),
		rowsEst: r.rows_est === null || r.rows_est < 0 ? null : r.rows_est
	}));
	const c = tables.filter((t) => coreSet.has(t.name)).sort(bySize);
	const o = tables.filter((t) => !coreSet.has(t.name)).sort(bySize);
	const sum = (l: TableSize[]) => l.reduce((s, t) => s + t.totalBytes, 0);
	return { core: c, other: o, coreBytes: sum(c), otherBytes: sum(o) };
}

/** Metric (1000-based) units, one decimal: "12.3 MB", "1.2 GB". */
export function formatBytes(n: number): string {
	if (n < 1000) return `${n} B`;
	const units = ['kB', 'MB', 'GB', 'TB'];
	let v = n / 1000;
	let i = 0;
	while (v >= 999.95 && i < units.length - 1) {
		v /= 1000;
		i++;
	}
	return `${v.toFixed(1)} ${units[i]}`;
}

export function diskUse(blocks: number, bfree: number, bavail: number, bsize: number): DiskUse {
	const sizeBytes = blocks * bsize;
	const freeBytes = bavail * bsize;
	const usedBytes = (blocks - bfree) * bsize;
	// df convention: used / (used + available to unprivileged users)
	const denom = usedBytes + freeBytes;
	return {
		sizeBytes,
		usedBytes,
		freeBytes,
		usedPct: denom > 0 ? Math.round((usedBytes / denom) * 1000) / 10 : 0
	};
}

export type SegmentKey = 'positions' | 'pruned' | 'h3' | 'rest';

export interface StorageSegment {
	key: SegmentKey;
	label: string;
	bytes: number;
	/** Share of the database, one decimal. Largest-remainder rounded, so the four add to 100.0. */
	pct: number;
}

export interface StorageSummary {
	segments: StorageSegment[];
	totalBytes: number;
	/** Part of "rest" in core tables (loader state, users, jobs, ...) and in everything else. */
	restCoreBytes: number;
	restOtherBytes: number;
	/** The core km_h3_* tables the H3 segment sums, largest first. */
	h3Tables: string[];
}

/**
 * The four-way split of the database for the Summary bar, from the grouped catalog rows.
 * H3 = core tables named km_h3_*; non-core variants (km_h3_*_bu, ...) are
 * "rest", so the bar follows what the services actually own. Percentages use the largest
 * remainder method on tenths, so they add to exactly 100.0.
 */
export function summariseStorage(g: StorageGroups): StorageSummary {
	const sum = (l: TableSize[]) => l.reduce((s, t) => s + t.totalBytes, 0);
	const one = (n: string) => g.core.find((t) => t.name === n)?.totalBytes ?? 0;
	const positions = one('km_positions');
	const pruned = one('km_pruned');
	const h3Core = g.core.filter((t) => t.name.startsWith('km_h3_'));
	const h3 = sum(h3Core);
	const restCoreBytes = g.coreBytes - positions - pruned - h3;
	const restOtherBytes = g.otherBytes;
	const totalBytes = g.coreBytes + g.otherBytes;
	const raw: [SegmentKey, string, number][] = [
		['positions', 'Input cache', positions],
		['pruned', 'Thinned positions', pruned],
		['h3', 'H3', h3],
		['rest', 'rest', restCoreBytes + restOtherBytes]
	];
	const tenths = raw.map(([, , b]) => (totalBytes > 0 ? (b / totalBytes) * 1000 : 0));
	const floors = tenths.map(Math.floor);
	let left = totalBytes > 0 ? 1000 - floors.reduce((a, b) => a + b, 0) : 0;
	const order = tenths
		.map((v, i) => ({ i, f: v - Math.floor(v) }))
		.sort((a, b) => b.f - a.f || a.i - b.i);
	for (const { i } of order) {
		if (left <= 0) break;
		floors[i]++;
		left--;
	}
	return {
		segments: raw.map(([key, label, bytes], i) => ({ key, label, bytes, pct: floors[i] / 10 })),
		totalBytes,
		restCoreBytes,
		restOtherBytes,
		h3Tables: h3Core.map((t) => t.name)
	};
}

/** Used share of the database's disk from which it counts as nearly full. */
export const DISK_WARN_PCT = 90;

export const diskNearlyFull = (d: DiskUse) => d.usedPct >= DISK_WARN_PCT;
