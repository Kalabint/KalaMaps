import { describe, it, expect } from 'vitest';
import { splitRuns, runsForTrips, TRIP_GAP_MS } from '$lib/utils/tripRuns';
import type { TrackPoint } from '$lib/utils/follow/trackLod';

/** Minimal TrackPoint; only ts is read by the splitter. */
const at = (ts: number): TrackPoint => ({ ts, lat: 0, lng: 0, speed: 0, course: 0, alt: 0 });

describe('splitRuns', () => {
	it('keeps a dense track as one run', () => {
		const r = splitRuns([at(0), at(1000), at(2000)]);
		expect(r).toHaveLength(1);
		expect(r[0].startedAt).toBe(0);
		expect(r[0].endedAt).toBe(2000);
		expect(r[0].points).toHaveLength(3);
	});

	it('splits on a gap of exactly TRIP_GAP_MS', () => {
		const r = splitRuns([at(0), at(TRIP_GAP_MS)]);
		expect(r).toHaveLength(2);
	});

	it('does not split one millisecond under the gap', () => {
		const r = splitRuns([at(0), at(TRIP_GAP_MS - 1)]);
		expect(r).toHaveLength(1);
	});

	it('keeps the boundary fix with the run it starts', () => {
		const r = splitRuns([at(0), at(TRIP_GAP_MS + 5)]);
		expect(r[1].startedAt).toBe(TRIP_GAP_MS + 5);
	});

	it('returns nothing for an empty track', () => {
		expect(splitRuns([])).toEqual([]);
	});

	it('honours a custom gap', () => {
		expect(splitRuns([at(0), at(5000)], 1000)).toHaveLength(2);
	});
});

describe('runsForTrips', () => {
	const dense = (from: number, n: number, step = 1000) =>
		Array.from({ length: n }, (_, i) => at(from + i * step));

	it('pairs each trip with the run starting at its recorded start', () => {
		const positions = [at(0), at(TRIP_GAP_MS + 1), at(TRIP_GAP_MS + 2)];
		const trips = [
			{ startedAt: 0, endedAt: 0, number: 1 },
			{ startedAt: TRIP_GAP_MS + 1, endedAt: TRIP_GAP_MS + 2, number: 2 }
		];
		const paired = runsForTrips(positions, trips);
		expect(paired).toHaveLength(2);
		expect(paired[0].run.points).toHaveLength(1);
		expect(paired[1].trip.number).toBe(2);
	});

	it('drops dwell beads that no trip claimed', () => {
		// Three runs; the middle is a parked bead with no trip.
		const positions = [at(0), at(TRIP_GAP_MS + 1), at(2 * TRIP_GAP_MS + 2)];
		const trips = [
			{ startedAt: 0, endedAt: 0, number: 1 },
			{ startedAt: 2 * TRIP_GAP_MS + 2, endedAt: 2 * TRIP_GAP_MS + 2, number: 2 }
		];
		const paired = runsForTrips(positions, trips);
		expect(paired).toHaveLength(2);
		expect(paired.map((p) => p.trip.number)).toEqual([1, 2]);
	});

	it('does not let a later trip steal an earlier run', () => {
		const positions = dense(0, 5);
		// Both trips claim a start before any run begins — the first trip takes
		// the earliest run, the second finds nothing left.
		const trips = [
			{ startedAt: 0, endedAt: 4000, number: 1 },
			{ startedAt: 0, endedAt: 4000, number: 2 }
		];
		const paired = runsForTrips(positions, trips);
		expect(paired).toHaveLength(1);
	});

	it('skips a trip with no run at or after its start', () => {
		const positions = dense(0, 3);
		const paired = runsForTrips(positions, [{ startedAt: 10_000_000, endedAt: 10_000_001 }]);
		expect(paired).toEqual([]);
	});
});
