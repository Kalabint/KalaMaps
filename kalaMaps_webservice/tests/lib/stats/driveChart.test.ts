import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { render } from '@testing-library/svelte';
import DriveChart, {
	breaksBefore,
	nearestIndex,
	hasEngineRows
} from '$lib/components/stats/DriveChart.svelte';

// A trip's point times, epoch ms: 1 Hz, then a 100 s stop, then a 10 min gap.
const T0 = Date.parse('2026-11-14T18:59:30.010Z');
const times = [T0, T0 + 1000, T0 + 2000, T0 + 102_000, T0 + 702_000];

describe('nearestIndex: the trip point for a chart time', () => {
	it('an exact hit returns that point', () => {
		expect(nearestIndex(times, T0 + 1000)).toBe(1);
		expect(nearestIndex(times, T0 + 702_000)).toBe(4);
	});

	it('between two points returns the nearer, the later on a tie', () => {
		expect(nearestIndex(times, T0 + 1400)).toBe(1);
		expect(nearestIndex(times, T0 + 1600)).toBe(2);
		expect(nearestIndex(times, T0 + 1500)).toBe(2);
		expect(nearestIndex(times, T0 + 60_000)).toBe(3);
	});

	it('before the first point returns the first, within the gap', () => {
		expect(nearestIndex(times, T0 - 5000)).toBe(0);
		expect(nearestIndex(times, T0 - 200_000)).toBe(-1);
	});

	it('after the last point returns the last, within the gap', () => {
		expect(nearestIndex(times, T0 + 760_000)).toBe(4);
		expect(nearestIndex(times, T0 + 900_000)).toBe(-1);
	});

	it('no point within the gap is none, not the nearest far one', () => {
		// Inside the 600 s gap: 298 s and 302 s from the points either side.
		expect(nearestIndex(times, T0 + 400_000)).toBe(-1);
		expect(nearestIndex(times, T0 + 400_000, Infinity)).toBe(3);
		expect(nearestIndex([], T0)).toBe(-1);
	});
});

describe('breaksBefore: a silence breaks the line, thinned rows do not', () => {
	const s = (...at: number[]) => at.map((v) => v * 1000);
	const at = (t: number[], kmh: number[]) => breaksBefore(t, kmh).flatMap((b, i) => (b ? [i] : []));

	it('a silence with the car moving at one end breaks', () => {
		expect(at(s(0, 71, 72, 73), [0, 33, 33, 34])).toEqual([1]);
	});

	it('rows up to the settle time and one usual spacing apart are joined', () => {
		expect(at(s(0, 1, 2, 63, 64), [30, 5, 5, 5, 20])).toEqual([]);
	});

	it("a stand's edges are joined, a long one breaks", () => {
		expect(at(s(0, 1, 101, 102), [10, 0, 0, 10])).toEqual([]);
		expect(at(s(0, 1, 201, 202), [10, 0, 0, 10])).toEqual([2]);
	});

	it('a tracker that sends rarely is joined at its own spacing', () => {
		expect(at(s(0, 90, 180, 270, 500), [50, 50, 50, 50, 50])).toEqual([4]);
	});
});

describe('hasEngineRows: a drive view needs an engine channel', () => {
	it('speed alone, or a failed request, has none', () => {
		expect(hasEngineRows({ t: [1, 2], kmh: [10, 20] })).toBe(false);
		expect(hasEngineRows(null)).toBe(false);
		expect(hasEngineRows(undefined)).toBe(false);
	});

	it('an engine channel with no value does not count', () => {
		expect(hasEngineRows({ t: [1, 2], kmh: [10, 20], rpm: [null, null] })).toBe(false);
	});

	it('any engine channel with a value does', () => {
		expect(hasEngineRows({ t: [1, 2], kmh: [10, 20], volts: [null, 12.4] })).toBe(true);
		expect(hasEngineRows({ t: [1, 2], kmh: [10, 20], rpm: [900, 1200] })).toBe(true);
	});
});

describe('DriveChart speed marks', () => {
	// The chart measures its width.
	beforeAll(() =>
		vi.stubGlobal(
			'ResizeObserver',
			class {
				observe() {}
				unobserve() {}
				disconnect() {}
			}
		)
	);
	afterAll(() => vi.unstubAllGlobals());

	const series = { t: [T0, T0 + 1000, T0 + 2000], kmh: [0, 60, 100], rpm: [800, 2000, 3000] };
	const marked = (speedMarks?: number[]) =>
		[...render(DriveChart, { series, speedMarks }).container.querySelectorAll('[data-mark]')].map(
			(l) => Number(l.getAttribute('data-mark'))
		);

	it('draws the marks the speed axis reaches, on the speed row only', () => {
		expect(marked([50, 80, 120])).toEqual([50, 80]);
	});

	it('draws none for an empty list', () => {
		expect(marked([])).toEqual([]);
		expect(marked()).toEqual([]);
	});
});
