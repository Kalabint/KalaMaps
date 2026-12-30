import { describe, it, expect, vi } from 'vitest';

vi.mock('$lib/server/storage/kalamapsDb', () => ({ kmQueryLong: vi.fn() }));

import { driveEnd } from '$lib/server/storage/passes';

/** A point's mark: the drive's number, a row of a stand, ignition off and not moving. */
const on = (drive: number) => 4 * drive;
const off = (drive: number) => 4 * drive + 3;
const bead = (drive: number) => 4 * drive + 2;
/** Points [seconds after the pass, mark] at an invented place. */
const points = (...p: [number, number][]) =>
	Float64Array.from(p.flatMap(([t, mark]) => [8, 47, t, mark]));

describe('driveEnd', () => {
	it('is not known while the drive goes on', () => {
		expect(driveEnd(points([-60, on(1)], [0, on(1)], [200, on(1)]))).toBeNull();
	});

	it('ends before the stand once a further drive follows: a two minute stop with ignition', () => {
		const stop = points([0, on(1)], [30, on(1)], [40, off(1)], [100, off(1)], [160, on(2)]);
		expect(driveEnd(stop)).toBe(30);
	});

	it('goes on through a two minute stop that no rule cuts', () => {
		expect(driveEnd(points([0, on(1)], [30, on(1)], [150, on(1)], [200, on(1)]))).toBeNull();
	});

	it('ends where the ignition stayed off to the end of what was read, not after a stall', () => {
		expect(driveEnd(points([0, on(1)], [30, on(1)], [40, off(1)], [110, off(1)]))).toBe(30);
		expect(driveEnd(points([0, on(1)], [30, on(1)], [40, off(1)], [80, off(1)]))).toBeNull();
		expect(driveEnd(points([0, on(1)], [30, off(1)], [50, on(1)], [110, on(1)]))).toBeNull();
	});

	it('leaves out the beads a stand ends on', () => {
		expect(driveEnd(points([0, on(1)], [30, on(1)], [90, bead(1)], [1200, on(2)]))).toBe(30);
	});

	it('takes the drive that came past, not one that ended before it', () => {
		const second = points([-90, on(1)], [0, on(2)], [30, on(2)], [2000, on(3)]);
		expect(driveEnd(second)).toBe(30);
	});
});
