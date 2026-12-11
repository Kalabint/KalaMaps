import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import {
	CORE_TABLES,
	DISK_WARN_PCT,
	diskNearlyFull,
	diskUse,
	formatBytes,
	groupTables,
	summariseStorage,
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

describe('summariseStorage', () => {
	const g = groupTables([
		row('km_positions', 6000, 4000, 1),
		row('km_pruned', 3000, 2000, 1),
		row('km_h3_agg', 1000, 800, 1),
		row('km_h3_stats', 500, 400, 1),
		row('km_jobs', 200, 200, 1),
		row('km_h3_agg_bu', 700, 500, 1),
		row('km_h3_agg_osm', 300, 200, 1),
		row('snap_2026', 300, 300, 1)
	]);
	const s = summariseStorage(g);
	const seg = (k: string) => s.segments.find((x) => x.key === k)!;
	it('orders the segments positions, pruned, H3, rest', () => {
		expect(s.segments.map((x) => x.key)).toEqual(['positions', 'pruned', 'h3', 'rest']);
	});
	it('counts only core km_h3_* tables as H3', () => {
		expect(seg('h3').bytes).toBe(1500);
		expect(seg('positions').bytes).toBe(6000);
		expect(seg('pruned').bytes).toBe(3000);
	});
	it('names the H3 tables it sums, largest first', () => {
		expect(s.h3Tables).toEqual(['km_h3_agg', 'km_h3_stats']);
	});
	it('puts non-core h3 variants and other core tables in rest, split core/other', () => {
		expect(s.restCoreBytes).toBe(200);
		expect(s.restOtherBytes).toBe(1300);
		expect(seg('rest').bytes).toBe(1500);
	});
	it('segments sum to the total', () => {
		expect(s.totalBytes).toBe(12000);
		expect(s.segments.reduce((a, x) => a + x.bytes, 0)).toBe(12000);
	});
	it('percentages carry one decimal and add to 100', () => {
		expect(s.segments.map((x) => x.pct)).toEqual([50, 25, 12.5, 12.5]);
		const t = summariseStorage(
			groupTables([row('km_positions', 1, 1, 1), row('km_pruned', 1, 1, 1), row('x', 1, 1, 1)])
		);
		expect(t.segments.map((x) => x.pct)).toEqual([33.4, 33.3, 0, 33.3]);
		expect(Math.round(t.segments.reduce((a, x) => a + x.pct, 0) * 10)).toBe(1000);
	});
	it('an empty catalog gives zeros', () => {
		const e = summariseStorage(groupTables([]));
		expect(e.totalBytes).toBe(0);
		expect(e.segments.every((x) => x.pct === 0)).toBe(true);
	});
});

describe('diskNearlyFull', () => {
	const at = (usedPct: number) => ({ sizeBytes: 0, usedBytes: 0, freeBytes: 0, usedPct });
	it('warns from DISK_WARN_PCT used', () => {
		expect(DISK_WARN_PCT).toBe(90);
		expect(diskNearlyFull(at(89.9))).toBe(false);
		expect(diskNearlyFull(at(90))).toBe(true);
		expect(diskNearlyFull(at(93.6))).toBe(true);
	});
});
