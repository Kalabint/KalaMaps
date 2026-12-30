import { describe, it, expect } from 'vitest';
import { groupTables, summariseStorage, type TableSizeRow } from '$lib/utils/storageUse';
import { barParts, parseStorageView, storageRows, type LiveTable } from '$lib/utils/storageView';

const row = (name: string, total: number): TableSizeRow => ({
	name,
	total_bytes: total,
	table_bytes: total,
	rows_est: 1
});

const summary = summariseStorage(
	groupTables([
		row('km_positions', 71_300_000_000),
		row('km_pruned', 32_300_000_000),
		row('km_h3_agg', 15_000_000_000),
		row('km_h3_stats', 3_000_000_000),
		row('km_h3_todo', 100_000_000),
		row('km_jobs', 41_200_000),
		row('km_h3_agg_bu', 20_000_000_000),
		row('snap_2026', 300_900_000_000)
	])
);

const live: LiveTable[] = [
	{ name: 'km_positions', rows: 5000, latestFixtime: '2026-12-11T12:00:00Z' },
	{ name: 'km_pruned', rows: 9000, latestFixtime: '2026-12-11T11:00:00Z' },
	{ name: 'km_h3_agg', rows: 700, latestFixtime: null }
];

describe('parseStorageView', () => {
	it('defaults to summary and keeps details', () => {
		expect(parseStorageView(null)).toBe('summary');
		expect(parseStorageView('junk')).toBe('summary');
		expect(parseStorageView('details')).toBe('details');
	});
});

describe('storageRows for an admin', () => {
	const rows = storageRows(live, summary, true);
	const r = (k: string) => rows.find((x) => x.key === k)!;
	it('lists positions, pruned, H3 and rest', () => {
		expect(rows.map((x) => x.key)).toEqual(['positions', 'pruned', 'h3', 'rest']);
	});
	it('takes the live columns from status/tables, H3 from km_h3_agg', () => {
		expect(r('positions').live?.rows).toBe(5000);
		expect(r('h3').liveName).toBe('km_h3_agg');
		expect(r('h3').live?.rows).toBe(700);
	});
	it('says that H3 sizes several core tables but counts the rows of one', () => {
		expect(r('h3').label).toBe('H3');
		expect(r('h3').bytes).toBe(18_100_000_000);
		expect(r('h3').note).toBe('size of 3 core km_h3_* tables; rows and fixtime of km_h3_agg');
	});
	it('gives rest a size and share but no live columns', () => {
		expect(r('rest').liveName).toBeNull();
		expect(r('rest').live).toBeNull();
		expect(r('rest').bytes).toBe(41_200_000 + 20_000_000_000 + 300_900_000_000);
		expect(r('rest').pct).toBe(72.5);
	});
	it('splits rest into core and other tables, small values in MB', () => {
		expect(r('rest').note).toBe('core 41.2 MB · other tables 320.9 GB');
	});
	it('has no sizes before the storage read, and no table count in the H3 note', () => {
		const loading = storageRows(live, null, true);
		expect(loading.every((x) => x.bytes === null && x.pct === null)).toBe(true);
		expect(loading.find((x) => x.key === 'h3')!.note).toBe('rows and fixtime of km_h3_agg');
		expect(loading.find((x) => x.key === 'rest')!.note).toBe('');
	});
	it('leaves live null until status/tables answers', () => {
		expect(storageRows([], summary, true).every((x) => x.live === null)).toBe(true);
	});
});

describe('storageRows for a non-admin', () => {
	const rows = storageRows(live, summary, false);
	it('has no rest row and names H3 by the table it reads', () => {
		expect(rows.map((x) => x.label)).toEqual(['Input cache', 'Thinned positions', 'km_h3_agg']);
		expect(rows.every((x) => x.note === '')).toBe(true);
	});
	it('carries no size or share, even when a summary is at hand', () => {
		expect(rows.every((x) => x.bytes === null && x.pct === null)).toBe(true);
	});
	it('keeps the live columns', () => {
		expect(rows.map((x) => x.live?.rows)).toEqual([5000, 9000, 700]);
	});
});

describe('barParts', () => {
	it('gives each part its unrounded width, the widths adding to 100', () => {
		const parts = barParts(summary);
		expect(parts.map((p) => p.key)).toEqual(['positions', 'pruned', 'h3', 'rest']);
		expect(parts.reduce((a, p) => a + p.width, 0)).toBeCloseTo(100, 9);
		expect(parts[0].width).toBeCloseTo((71.3 / 442.6412) * 100, 6);
	});
	it('draws nothing for a part with no bytes', () => {
		const s = summariseStorage(groupTables([row('km_positions', 10), row('snap', 30)]));
		expect(barParts(s).map((p) => p.key)).toEqual(['positions', 'rest']);
	});
	it('is empty for an empty catalog', () => {
		expect(barParts(summariseStorage(groupTables([])))).toEqual([]);
	});
});
