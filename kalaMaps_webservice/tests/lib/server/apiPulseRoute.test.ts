import { describe, it, expect } from 'vitest';
import { shiftDay, dayDelta, clampDays } from '$lib/utils/pulseWindow';
import { nextLocalDay } from '$lib/server/storage/pulse';

// The window the page requests is derived here. These helpers were WRONG twice:
// shiftDay's first version walked a negative offset with nextLocalDay (always
// forward), so "the 7 days ending today" resolved to a date six weeks ahead and
// the query matched nothing. A wrong label is a silent empty page, so the
// arithmetic is pinned against month, year and DST boundaries.

const ZRH = 'Europe/Zurich';

describe('dayDelta', () => {
	it('is signed and counts whole days', () => {
		expect(dayDelta('2026-09-26', '2026-09-27')).toBe(1);
		expect(dayDelta('2026-09-27', '2026-09-26')).toBe(-1);
		expect(dayDelta('2026-09-26', '2026-09-26')).toBe(0);
		expect(dayDelta('2026-09-30', '2026-10-01')).toBe(1);
		expect(dayDelta('2026-12-31', '2027-01-01')).toBe(1);
	});
});

describe('shiftDay', () => {
	it('returns the same label for a zero offset', () => {
		expect(shiftDay(ZRH, '2026-09-26', 0)).toBe('2026-09-26');
	});

	it('walks backwards, which is the case the first version got wrong', () => {
		expect(shiftDay(ZRH, '2026-09-26', -1)).toBe('2026-09-25');
		expect(shiftDay(ZRH, '2026-09-26', -6)).toBe('2026-09-20');
	});

	it('walks forwards', () => {
		expect(shiftDay(ZRH, '2026-09-26', 1)).toBe('2026-09-27');
		expect(shiftDay(ZRH, '2026-09-26', 6)).toBe('2026-10-02');
	});

	it('crosses month, year and leap-day boundaries in both directions', () => {
		expect(shiftDay(ZRH, '2026-10-01', -1)).toBe('2026-09-30');
		expect(shiftDay(ZRH, '2026-09-30', 1)).toBe('2026-10-01');
		expect(shiftDay(ZRH, '2027-01-01', -1)).toBe('2026-12-31');
		expect(shiftDay(ZRH, '2026-12-31', 1)).toBe('2027-01-01');
		expect(shiftDay(ZRH, '2028-03-01', -1)).toBe('2028-02-29');
		expect(shiftDay(ZRH, '2028-02-28', 1)).toBe('2028-02-29');
	});

	it('crosses a DST transition without skipping or repeating a day', () => {
		// Zurich springs forward 2026-03-29, falls back 2026-10-25.
		expect(shiftDay(ZRH, '2026-03-29', -1)).toBe('2026-03-28');
		expect(shiftDay(ZRH, '2026-03-31', -2)).toBe('2026-03-29');
		expect(shiftDay(ZRH, '2026-10-25', -1)).toBe('2026-10-24');
		expect(shiftDay(ZRH, '2026-10-26', -1)).toBe('2026-10-25');
	});

	it('lands on a contiguous run for the window the page actually asks for', () => {
		// 7 days ending today: every step must be exactly one day back.
		const end = '2026-09-26';
		const labels: string[] = [];
		for (let i = 6; i >= 0; i--) labels.push(shiftDay(ZRH, end, -i));
		expect(labels).toEqual([
			'2026-09-20',
			'2026-09-21',
			'2026-09-22',
			'2026-09-23',
			'2026-09-24',
			'2026-09-25',
			'2026-09-26'
		]);
		for (let i = 1; i < labels.length; i++) {
			expect(nextLocalDay(ZRH, labels[i - 1])).toBe(labels[i]);
		}
	});

	it('agrees with a direct dayDelta for every offset in the allowed range', () => {
		// The loop bound is |offset| + 4, so this also proves the walk converges
		// rather than falling out of the loop with the wrong label.
		for (let offset = -31; offset <= 31; offset++) {
			expect(dayDelta('2026-09-26', shiftDay(ZRH, '2026-09-26', offset))).toBe(offset);
		}
	});
});

describe('clampDays', () => {
	it('defaults to 7 and stays inside the measured cost envelope', () => {
		// 7 days over several devices measured 806 ms; 8 days 1.5 s. Beyond ~31 the scan
		// dominates, so the cap is a cost bound, not a display preference.
		expect(clampDays(null)).toBe(7);
		expect(clampDays('14')).toBe(14);
		expect(clampDays('0')).toBe(1);
		expect(clampDays('-5')).toBe(1);
		expect(clampDays('900')).toBe(31);
		expect(clampDays('nonsense')).toBe(7);
		expect(clampDays('3.7')).toBe(3);
	});
});
