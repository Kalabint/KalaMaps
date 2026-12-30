import { describe, it, expect, vi, beforeEach } from 'vitest';

const { extent, stats, rows } = vi.hoisted(() => ({
	extent: vi.fn(),
	stats: vi.fn(),
	rows: vi.fn()
}));
vi.mock('$lib/server/storage/kalamapsDb', () => ({
	kmQueryLong: vi.fn(),
	resolveTripExtent: extent,
	queryTripStats: stats
}));
vi.mock('$lib/server/storage/keptTrips', () => ({
	queryKeptTrips: vi.fn(),
	queryTripRows: rows
}));

import { queryDriveAt, queryDriveStats, queryWindowStats } from '$lib/server/storage/drives';

const T = Date.parse('2026-01-02T07:00:00Z');
const min = (n: number) => T + n * 60_000;
const run = { from: new Date(min(0)), to: new Date(min(90)), truncated: false };
const drive = (a: number, b: number) => ({
	started_at: min(a) + 0.4,
	ended_at: min(b),
	duration_s: (b - a) * 60,
	distance_m: 6000,
	max_kmh: 80,
	start_lat: 46,
	start_lon: 7,
	end_lat: 46.1,
	end_lon: 7.1
});

beforeEach(() => {
	extent.mockReset().mockResolvedValue(run);
	rows.mockReset().mockResolvedValue([drive(0, 20), drive(60, 90)]);
	stats.mockReset();
});

describe('queryDriveAt', () => {
	it("opens the list's drive around the instant, not the whole run", async () => {
		const h = await queryDriveAt('s', 1, new Date(min(70)));
		expect([h!.from.getTime(), h!.to.getTime()]).toEqual([min(60), min(90)]);
	});

	it("takes a tap carried in whole seconds on a drive's first fix", async () => {
		const h = await queryDriveAt('s', 1, new Date(min(60)));
		expect(h!.drive).not.toBeNull();
	});

	it('opens the run between two drives, and on a drive of one fix', async () => {
		expect(await queryDriveAt('s', 1, new Date(min(40)))).toEqual({ ...run, drive: null });
		rows.mockResolvedValue([drive(70, 70)]);
		expect((await queryDriveAt('s', 1, new Date(min(70))))!.drive).toBeNull();
	});

	it('knows silences only for another gap than the list has', async () => {
		expect((await queryDriveAt('s', 1, new Date(min(70)), 3600))!.drive).toBeNull();
		expect(rows).not.toHaveBeenCalled();
	});
});

describe('queryDriveStats', () => {
	it("gives the list's distance, time and top speed over the window's own", async () => {
		stats.mockResolvedValue({
			points: 9,
			distanceKm: 5.1,
			durationS: 1799,
			movingS: 900,
			maxKmh: 140,
			avgKmh: 10,
			avgMovingKmh: 20
		});
		const h = await queryDriveAt('s', 1, new Date(min(70)));
		expect(await queryDriveStats('s', 1, h!)).toEqual({
			points: 9,
			distanceKm: 6,
			durationS: 1800,
			movingS: 900,
			maxKmh: 80,
			avgKmh: 12,
			avgMovingKmh: 24
		});
	});
});

describe('queryWindowStats', () => {
	const whole = { points: 9, distanceKm: 4.2, durationS: 1800, movingS: 1500, maxKmh: 99 };
	beforeEach(() => stats.mockResolvedValue(whole));

	it("answers a drive's window with the list's figures", async () => {
		const s = await queryWindowStats('s', 1, new Date(min(60)), new Date(min(90)));
		expect(s).toMatchObject({ distanceKm: 6, maxKmh: 80, movingS: 1500 });
	});

	it('answers any other window from its own fixes', async () => {
		for (const to of [min(80), min(120)]) {
			expect(await queryWindowStats('s', 1, new Date(min(60)), new Date(to))).toEqual(whole);
		}
	});
});
