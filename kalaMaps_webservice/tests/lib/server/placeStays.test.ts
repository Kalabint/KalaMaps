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
		const rows = await queryPlaceStays('s', 1, 'all', 60 * MIN);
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
		const [, running] = await queryPlaceStays('s', 1, 'all', 500 * MIN);
		expect(running.slice(2)).toEqual([20 * MIN, null, 120, 10 * MIN, 22 * MIN]);
	});
});
