import { describe, expect, it } from 'vitest';
import {
	dateFromDayText,
	dateFromIso,
	endOfDay,
	isoText,
	localDayText,
	placePicker,
	startOfDay
} from '$lib/utils/dateField';

describe('localDayText', () => {
	it('is empty for none or an invalid date', () => {
		expect(localDayText(null)).toBe('');
		expect(localDayText(undefined)).toBe('');
		expect(localDayText(new Date(NaN))).toBe('');
	});

	it('reads the local day, not the UTC one', () => {
		// Local 00:30 and 23:30 are a different UTC day in any zone but UTC itself.
		expect(localDayText(new Date(2026, 5, 1, 0, 30))).toBe('2026-06-01');
		expect(localDayText(new Date(2026, 5, 1, 23, 30))).toBe('2026-06-01');
	});

	it('keeps the day across the spring-forward and fall-back days', () => {
		for (const [m, d] of [
			[2, 29],
			[2, 30],
			[2, 31],
			[9, 25],
			[9, 26]
		]) {
			const day = new Date(2026, m, d);
			expect(localDayText(day)).toBe(localDayText(new Date(2026, m, d, 12)));
			expect(dateFromDayText(localDayText(day))?.getTime()).toBe(day.getTime());
		}
	});
});

describe('dateFromDayText', () => {
	it('round-trips a day to local midnight', () => {
		const d = dateFromDayText('2024-02-29');
		expect(d).toEqual(new Date(2024, 1, 29));
		expect(localDayText(d)).toBe('2024-02-29');
	});

	it('is null for empty, malformed or impossible days', () => {
		expect(dateFromDayText('')).toBeNull();
		expect(dateFromDayText(null)).toBeNull();
		expect(dateFromDayText('29.02.2024')).toBeNull();
		expect(dateFromDayText('2025-02-30')).toBeNull();
	});

	it('takes the day of a full ISO timestamp as written', () => {
		expect(dateFromDayText('2026-03-05T22:00:00.000Z')).toEqual(new Date(2026, 2, 5));
	});
});

describe('isoText / dateFromIso', () => {
	it('round-trips an instant exactly, seconds and milliseconds included', () => {
		const iso = '2026-07-01T10:20:30.456Z';
		expect(isoText(dateFromIso(iso))).toBe(iso);
	});

	it('is empty for none', () => {
		expect(isoText(null)).toBe('');
		expect(isoText(new Date(NaN))).toBe('');
		expect(dateFromIso('')).toBeNull();
		expect(dateFromIso(null)).toBeNull();
		expect(dateFromIso('nonsense')).toBeNull();
	});
});

describe('startOfDay / endOfDay', () => {
	it('bound the local day whatever the time of day', () => {
		const d = new Date(2026, 5, 1, 15, 45, 12, 300);
		expect(startOfDay(d)).toEqual(new Date(2026, 5, 1, 0, 0, 0, 0));
		expect(endOfDay(d)).toEqual(new Date(2026, 5, 1, 23, 59, 59, 999));
	});

	it('keep a day with a time of day inside its own bounds (same day allowed both ways)', () => {
		const d = new Date(2026, 5, 1, 9, 30);
		expect(d >= startOfDay(d) && d <= endOfDay(d)).toBe(true);
		expect(startOfDay(d) <= endOfDay(d)).toBe(true);
	});
});

describe('placePicker', () => {
	const picker = { width: 280, height: 300 };
	const vp = { width: 1400, height: 900 };

	it('opens under the input when it fits', () => {
		expect(placePicker({ top: 100, bottom: 130, left: 200 }, picker, vp)).toEqual({
			top: 134,
			left: 200
		});
	});

	it('opens above when there is no room below', () => {
		expect(placePicker({ top: 670, bottom: 700, left: 200 }, picker, vp)).toEqual({
			top: 670 - 300 - 4,
			left: 200
		});
	});

	it('is pinned to the top edge when neither side has room', () => {
		expect(
			placePicker({ top: 100, bottom: 130, left: 200 }, { width: 280, height: 700 }, { width: 1400, height: 600 })
		).toEqual({ top: 4, left: 200 });
	});

	it('shifts left when the right edge would overflow', () => {
		expect(placePicker({ top: 100, bottom: 130, left: 1300 }, picker, vp).left).toBe(1400 - 280 - 4);
	});

	it('keeps the calendar on a 390 px viewport', () => {
		const phone = { width: 390, height: 800 };
		const r = placePicker({ top: 400, bottom: 430, left: 300 }, picker, phone);
		expect(r.left).toBe(390 - 280 - 4);
		expect(r.left).toBeGreaterThanOrEqual(4);
		expect(r.top + 300).toBeLessThanOrEqual(800);
	});
});
