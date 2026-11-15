import { describe, it, expect } from 'vitest';
import { nearestIndex } from '$lib/components/stats/DriveChart.svelte';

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
