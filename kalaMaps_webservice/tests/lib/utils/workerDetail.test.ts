import { describe, it, expect } from 'vitest';
import { DATA_STATE, detailRows, plainValue, runState } from '$lib/utils/workerDetail';

describe('state words', () => {
	it('says running / stopped and up to date / behind / out of date', () => {
		expect(runState(true)).toBe('running');
		expect(runState(false)).toBe('stopped');
		expect([DATA_STATE.fresh, DATA_STATE.behind, DATA_STATE.stale]).toEqual([
			'up to date',
			'behind',
			'out of date'
		]);
	});
});

describe('plainValue', () => {
	it.each([
		[false, 'off'],
		[true, 'on'],
		[60, '60'],
		['light', 'light'],
		[null, 'none'],
		['', 'none']
	])('%j -> %s', (v, want) => {
		expect(plainValue(v)).toBe(want);
	});
});

describe('detailRows', () => {
	it('labels the loader and pruner keys', () => {
		expect(detailRows({ tick_s: 60.0, sources: 0, current_job: null, enabled: true })).toEqual([
			{ key: 'tick_s', label: 'Interval', value: '60 s' },
			{ key: 'sources', label: 'Connections', value: 'none' },
			{ key: 'current_job', label: 'Current job', value: 'none' },
			{ key: 'enabled', label: 'Track processing', value: 'on' }
		]);
		expect(detailRows({ current_job: 42, sources: 2 })).toEqual([
			{ key: 'current_job', label: 'Current job', value: '#42' },
			{ key: 'sources', label: 'Connections', value: '2' }
		]);
	});

	it('labels the statistics keys and keeps the technical ones raw', () => {
		const rows = detailRows({
			engine: 'v2 line-hex (km_pruned)',
			h3_mode: 'light',
			h3_enabled_devices: 3,
			source: 'derived · h3 ingest cursors',
			latest_h3: '2026-05-01T12:30:00.000Z'
		});
		expect(rows.map((r) => [r.key, r.label])).toEqual([
			['engine', null],
			['h3_mode', 'Statistics detail'],
			['h3_enabled_devices', 'Devices taking part'],
			['source', null],
			['latest_h3', 'Statistics up to']
		]);
		expect(rows[0].value).toBe('v2 line-hex (km_pruned)');
		expect(rows[4].value).toMatch(/1 May 2026/);
		expect(detailRows({ latest_h3: '—' })[0].value).toBe('none');
	});

	it('keeps an unknown key, raw and technical', () => {
		expect(detailRows({ new_thing: { a: 1 }, other: 5 })).toEqual([
			{ key: 'new_thing', label: null, value: '{"a":1}' },
			{ key: 'other', label: null, value: '5' }
		]);
		expect(detailRows(null)).toEqual([]);
	});
});
