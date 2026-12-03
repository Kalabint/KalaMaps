import { describe, it, expect } from 'vitest';
import { plainValue, technicalRows } from '$lib/utils/workerDetail';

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

describe('technicalRows', () => {
	it('leaves out what the pipeline panel shows in words', () => {
		expect(
			technicalRows({
				tick_s: 60,
				sources: 1,
				current_job: null,
				enabled: true,
				engine: 'v2 line-hex (km_pruned)',
				h3_mode: 'light',
				h3_enabled_devices: 3,
				latest_h3: '2026-05-01T12:30:00.000Z'
			})
		).toEqual([{ key: 'engine', value: 'v2 line-hex (km_pruned)' }]);
	});

	it('keeps an unknown key raw', () => {
		expect(technicalRows({ new_thing: { a: 1 }, other: 5 })).toEqual([
			{ key: 'new_thing', value: '{"a":1}' },
			{ key: 'other', value: '5' }
		]);
		expect(technicalRows(null)).toEqual([]);
	});
});
