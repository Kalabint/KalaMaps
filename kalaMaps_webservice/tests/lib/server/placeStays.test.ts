import { describe, expect, it, vi } from 'vitest';
import { queryPlaceStays } from '$lib/server/storage/placeStays';

const drives = vi.hoisted(() => ({ rows: [] as Record<string, number>[] }));
vi.mock('$lib/server/storage/keptTrips', () => ({ queryTripRows: async () => drives.rows }));
const seen = vi.hoisted(() => ({ at: 0 }));
vi.mock('$lib/server/storage/review', () => ({
	firstFix: async () => new Date(0),
	lastFix: async () => new Date(seen.at)
}));

const MIN = 60_000;
/** A range that holds every drive below. */
const ALL = [new Date(0), new Date(1000 * MIN)] as const;
const drive = (from: number, to: number) => ({
	started_at: from * MIN,
	ended_at: to * MIN,
	start_lon: 20,
	start_lat: 10,
	end_lon: 20,
	end_lat: 10
});

describe('queryPlaceStays', () => {
	it('leaves out a halt of under five minutes, not one of unknown length', async () => {
		drives.rows = [drive(10, 20), drive(24, 30), drive(35, 40)];
		seen.at = 40 * MIN;
		const rows = await queryPlaceStays('s', 1, ...ALL, 60 * MIN);
		// The departure without an arrival, and the five minutes; the four are gone.
		expect(rows.map(([, , arrived, left]) => [arrived, left])).toEqual([
			[null, 10 * MIN],
			[30 * MIN, 35 * MIN],
			// The running one, not heard from after arriving.
			[40 * MIN, null]
		]);
	});

	it('counts the running stay to the newest position and keeps it, however short', async () => {
		drives.rows = [drive(10, 20)];
		seen.at = 22 * MIN;
		const [, running] = await queryPlaceStays('s', 1, ...ALL, 500 * MIN);
		expect(running.slice(2)).toEqual([20 * MIN, null, 120, 10 * MIN, 22 * MIN]);
	});

	it('clips the stays to the range and leaves out those outside it', async () => {
		drives.rows = [drive(10, 20), drive(30, 40), drive(80, 90), drive(200, 210)];
		seen.at = 300 * MIN;
		const rows = await queryPlaceStays('s', 1, new Date(35 * MIN), new Date(60 * MIN), 400 * MIN);
		// One stay: from 40, ending after `to` at 80, so counted to 60.
		expect(rows).toEqual([[20, 10, 40 * MIN, 80 * MIN, 20 * 60, 30 * MIN, 60 * MIN]]);
	});
});
