import { describe, expect, it, vi } from 'vitest';
import { queryPlaceStays } from '$lib/server/storage/placeStays';

const drives = vi.hoisted(() => ({ rows: [] as Record<string, number>[] }));
vi.mock('$lib/server/storage/keptTrips', () => ({ queryTripRows: async () => drives.rows }));
vi.mock('$lib/server/storage/review', () => ({ firstFix: async () => new Date(0) }));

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
		const rows = await queryPlaceStays('s', 1, 'all', 50 * MIN);
		// The departure without an arrival, and the five minutes; the four are gone.
		expect(rows.map(([, , arrived, left]) => [arrived, left])).toEqual([
			[null, 10 * MIN],
			[30 * MIN, 35 * MIN]
		]);
	});
});
