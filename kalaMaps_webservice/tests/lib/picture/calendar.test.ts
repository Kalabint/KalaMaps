import { describe, it, expect } from 'vitest';
import { dayShare, longestDayM, scaleMarks } from '$lib/picture/calendar';

describe('the scale of days', () => {
	it('runs from 0 to the longest day, never downwards', () => {
		expect(dayShare(0, 300_000)).toBe(0);
		expect(dayShare(300_000, 300_000)).toBe(1);
		expect(dayShare(10_000, 300_000)).toBeCloseTo(Math.log(2) / Math.log(31));
		const shares = Array.from({ length: 301 }, (_, km) => dayShare(km * 1000, 300_000));
		for (let i = 1; i < shares.length; i++) expect(shares[i]).toBeGreaterThan(shares[i - 1]);
	});

	it('tops out at the longest day, at least 1 km', () => {
		expect(longestDayM([])).toBe(1000);
		expect(longestDayM([['a', 200]])).toBe(1000);
		expect(
			longestDayM([
				['a', 200],
				['b', 56_000]
			])
		).toBe(56_000);
	});

	it.each([
		[6, ['0', '6.0 km']],
		[60, ['0', '10', '60.0 km']],
		// 100 would stand in the longest day's text.
		[112, ['0', '10', '112 km']],
		[353, ['0', '10', '100', '353 km']],
		[1216, ['0', '10', '100', '1216 km']]
	])('names what fits for a longest day of %i km', (km, texts) => {
		const marks = scaleMarks(km * 1000, 240);
		expect(marks.map((m) => m.text)).toEqual(texts);
		expect(marks.at(-1)!.share).toBe(1);
		for (const m of marks.slice(0, -1))
			expect(m.share).toBe(dayShare(Number(m.text) * 1000, km * 1000));
	});
});
