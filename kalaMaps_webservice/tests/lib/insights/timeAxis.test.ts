import { describe, it, expect, vi } from 'vitest';
import { timeTicks, dayMarks, drawTickClocks, TIME_TICK_MIN_PX } from '$lib/components/insights/timeAxis';
import { clockAt, clockSecAt } from '$lib/utils/dateLabels';

// Local times, so that round ticks and midnights are the runner's own.
const at = (h: number, m = 0, s = 0, day = 14) => new Date(2026, 10, day, h, m, s).getTime();

describe('timeTicks: round times that follow the zoom', () => {
	const widths = [200, 330, 900];
	const windows: [number, number][] = [
		[at(1, 7), at(23, 41)],
		[at(8, 3), at(9, 55)],
		[at(8, 3, 12), at(8, 13, 12)],
		[at(8, 3, 12), at(8, 4, 12)],
		[at(8, 3, 12), at(8, 3, 32)]
	];

	it('stay inside the window, ascending, and keep their distance', () => {
		for (const [from, to] of windows)
			for (const width of widths) {
				const ticks = timeTicks(from, to, width);
				expect(ticks.length).toBeGreaterThan(0);
				expect(ticks[0].ms).toBeGreaterThanOrEqual(from);
				expect(ticks[ticks.length - 1].ms).toBeLessThanOrEqual(to);
				for (let i = 1; i < ticks.length; i++)
					expect(((ticks[i].ms - ticks[i - 1].ms) / (to - from)) * width).toBeGreaterThanOrEqual(
						TIME_TICK_MIN_PX
					);
			}
	});

	it('are whole hours over a long drive, with no seconds', () => {
		const ticks = timeTicks(at(8, 3), at(15, 55), 900);
		expect(ticks.map((t) => t.ms)).toEqual([9, 10, 11, 12, 13, 14, 15].map((h) => at(h)));
		expect(ticks[0].label).toBe(clockAt(at(9)));
	});

	it('are seconds in a short window, all labelled with them', () => {
		const ticks = timeTicks(at(8, 3, 12), at(8, 3, 32), 600);
		expect(ticks.every((t) => (t.ms - at(8, 3)) % 5000 === 0 || t.ms % 1000 === 0)).toBe(true);
		expect(ticks[1].ms - ticks[0].ms).toBeLessThanOrEqual(5000);
		expect(ticks.map((t) => t.label)).toEqual(ticks.map((t) => clockSecAt(t.ms)));
	});

	it('are none where no label fits', () => {
		expect(timeTicks(at(8), at(9), 40)).toEqual([]);
	});
});

describe('dayMarks: the date where it changes', () => {
	const drive: [number, number] = [at(22), at(2, 0, 0, 15)];

	it('none for a drive within one day', () => {
		expect(dayMarks([at(1), at(23)], [at(1), at(23)], 600)).toEqual([]);
	});

	it('the first day at the start and the next at its midnight', () => {
		expect(dayMarks(drive, drive, 600).map((d) => d.ms)).toEqual([at(22), at(0, 0, 0, 15)]);
	});

	it('the day of a window past midnight, or before it', () => {
		const late: [number, number] = [at(1, 0, 0, 15), at(2, 0, 0, 15)];
		expect(dayMarks(drive, late, 600).map((d) => d.ms)).toEqual([late[0]]);
		expect(dayMarks(drive, [at(22), at(23)], 600).map((d) => d.ms)).toEqual([at(22)]);
	});

	it('leaves the start out where midnight stands close behind it', () => {
		const marks = dayMarks(drive, [at(23, 59), at(1, 0, 0, 15)], 600);
		expect(marks.map((d) => d.ms)).toEqual([at(0, 0, 0, 15)]);
	});
});

describe('drawTickClocks: the times under the km ticks', () => {
	const draw = (clockOf: (km: number) => number | null, x = (km: number) => 40 + km * 60) => {
		const fillText = vi.fn();
		const ctx = { fillText, measureText: () => ({ width: 30 }) };
		drawTickClocks(
			ctx as unknown as CanvasRenderingContext2D,
			[0, 1, 2],
			clockOf,
			x,
			[100, 112],
			400
		);
		return fillText.mock.calls;
	};

	it('writes the time at each tick, and km beside the row of numbers', () => {
		const calls = draw((km) => at(8) + km * 900_000);
		expect(calls[0]).toEqual(['km', 4, 100]);
		expect(calls.slice(1)).toEqual([0, 1, 2].map((k) => [clockAt(at(8, 15 * k)), 40 + k * 60, 112]));
	});

	it('takes seconds where ticks are under a minute apart, and none without a time', () => {
		const calls = draw((km) => (km === 1 ? null : at(8) + km * 20_000));
		expect(calls.slice(1).map((c) => c[0])).toEqual([clockSecAt(at(8)), clockSecAt(at(8, 0, 40))]);
	});

	it('leaves out a time that would run into the one before', () => {
		const calls = draw(
			(km) => at(8) + km * 900_000,
			(km) => 40 + km * 20
		);
		expect(calls.slice(1).map((c) => c[1])).toEqual([40, 80]);
	});
});
