import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import {
	CORE_TABLES,
	diskUse,
	formatBytes,
	groupTables,
	type TableSizeRow
} from '$lib/utils/storageUse';

const row = (name: string, total: number, table: number, rows: number | null): TableSizeRow => ({
	name,
	total_bytes: total,
	table_bytes: table,
	rows_est: rows
});

describe('groupTables', () => {
	const g = groupTables([
		row('zz_bench', 500, 400, 10),
		row('km_pruned', 9000, 6000, 1000),
		row('km_positions', 20000, 12000, 5000),
		row('km_jobs', 9000, 9000, -1),
		row('snap_2026', 700, 700, 3)
	]);
	it('splits core from other and sorts by total, ties by name', () => {
		expect(g.core.map((t) => t.name)).toEqual(['km_positions', 'km_jobs', 'km_pruned']);
		expect(g.other.map((t) => t.name)).toEqual(['snap_2026', 'zz_bench']);
	});
	it('sums and derives index bytes', () => {
		expect(g.coreBytes).toBe(38000);
		expect(g.otherBytes).toBe(1200);
		expect(g.core[0].indexBytes).toBe(8000);
	});
	it('maps a never-analysed reltuples (-1) to null', () => {
		expect(g.core.find((t) => t.name === 'km_jobs')!.rowsEst).toBeNull();
	});
});

describe('formatBytes', () => {
	it('uses metric units with one decimal', () => {
		expect(formatBytes(999)).toBe('999 B');
		expect(formatBytes(12_345_000)).toBe('12.3 MB');
		expect(formatBytes(1_234_000_000)).toBe('1.2 GB');
		expect(formatBytes(999_960)).toBe('1.0 MB');
	});
});

describe('diskUse', () => {
	it('computes used, free and percentage like df', () => {
		const d = diskUse(1000, 400, 350, 4096);
		expect(d.sizeBytes).toBe(4_096_000);
		expect(d.usedBytes).toBe(600 * 4096);
		expect(d.freeBytes).toBe(350 * 4096);
		expect(d.usedPct).toBe(63.2);
	});
});

// The schema files live in the repo root, above the webservice directory. A run that
// only mounts kalaMaps_webservice (the docker npm shim) cannot see them and skips.
const root = resolve(process.cwd(), '..');
describe.skipIf(!existsSync(resolve(root, 'loader/schema.sql')))('CORE_TABLES', () => {
	it('equals the tables the schema files create', () => {
		const files = [
			'loader/schema.sql',
			'pruner/schema.sql',
			...readdirSync(resolve(root, 'future_position_stats'))
				.filter((f) => f.endsWith('.sql') && !/^(test_|prototype_)/.test(f))
				.map((f) => `future_position_stats/${f}`),
			'kalaMaps_webservice/src/lib/server/storage/kalamapsDb.ts'
		];
		const derived = new Set<string>();
		for (const f of files) {
			const text = readFileSync(resolve(root, f), 'utf8');
			for (const m of text.matchAll(/CREATE TABLE IF NOT EXISTS\s+(?:public\.)?(\w+)/gi))
				derived.add(m[1]);
		}
		expect([...CORE_TABLES].sort()).toEqual([...derived].sort());
	});
});
