import { describe, it, expect, vi, beforeEach } from 'vitest';

const { long, plain } = vi.hoisted(() => ({ long: vi.fn(), plain: vi.fn() }));
vi.mock('$lib/server/storage/kalamapsDb', () => ({ kmQueryLong: long, kmQuery: plain }));

import {
	TRACK_MAX,
	encodeTrack,
	forgetReviews,
	frequentPlaces,
	queryReview,
	queryReviewTrack,
	type Trip
} from '$lib/server/storage/review';
import { parseReviewPeriod } from '$lib/shared/review';
import { callTool } from '$lib/server/api/mcpTools';

const at = (iso: string) => Date.parse(iso);
const trip = (start: string, km: number, ends: Trip['ends']) => ({
	day: start.slice(0, 10),
	started_at: at(start),
	ended_at: at(start) + 3_600_000,
	distance_m: km * 1000,
	start_lon: ends[0][0],
	start_lat: ends[0][1],
	end_lon: ends[1][0],
	end_lat: ends[1][1]
});

const HOME: [number, number] = [8, 47];
const WORK: [number, number] = [8.2, 47.1];
const TRIPS = [
	trip('2026-10-01T08:00:00Z', 90, [HOME, WORK]),
	trip('2026-11-02T08:00:00Z', 10, [HOME, WORK]),
	trip('2026-11-03T08:00:00Z', 20, [HOME, WORK]),
	trip('2026-11-20T08:00:00Z', 70, [HOME, WORK]),
	trip('2026-12-02T08:00:00Z', 15, [HOME, WORK]),
	trip('2026-12-02T18:00:00Z', 25, [WORK, HOME])
];

let since = '2026-09-15T00:00:00Z';

/** Answers each statement from TRIPS, within the window it asks for. */
beforeEach(() => {
	forgetReviews();
	since = '2026-09-15T00:00:00Z';
	plain.mockReset().mockResolvedValue({ rows: [] });
	long.mockReset().mockImplementation(async (sql: string, p: unknown[]) => {
		if (sql.includes('LIMIT 1')) return { rows: [{ t: at(since) }] };
		if (sql.includes('km_device_hour_cells')) return { rows: [{ cur: 7, prev: 4, ever: 11 }] };
		if (sql.includes('ST_DistanceSphere(geom, ST_SetSRID')) return { rows: [{ m: 1234.4 }] };
		const within = TRIPS.filter(
			(t) => t.started_at >= at(p[3] as string) && t.started_at < at(p[4] as string)
		);
		if (sql.includes('AS hour'))
			return { rows: within.map((t) => ({ day: t.day, hour: 8, s: 3600 })) };
		return { rows: within };
	});
});

const review = (period: string, now: string) =>
	queryReview('UTC', 'srv', 1, parseReviewPeriod(period)!, new Date(now));

describe('queryReview', () => {
	it('holds at most six statements at once over both periods', async () => {
		since = '2024-09-15T00:00:00Z';
		const answer = long.getMockImplementation()!;
		let running = 0;
		let most = 0;
		let months = 0;
		long.mockImplementation(async (sql: string, p: unknown[]) => {
			most = Math.max(most, ++running);
			if (sql.includes('AS hour')) months++;
			await new Promise((r) => setTimeout(r, 1));
			running--;
			return answer(sql, p);
		});
		await review('2026', '2027-01-10T00:00:00Z');
		// Both years, the month after, and back to the first record for the drive before.
		expect(months).toBe(24 + 1 + 4);
		expect(most).toBe(6);
	});

	it('reads an open month once for two who ask at the same time', async () => {
		const now = new Date().toISOString();
		const month = now.slice(0, 7);
		const [a, b] = await Promise.all([review(month, now), review(month, now)]);
		expect(b).toBe(a);
		expect(long.mock.calls.filter(([sql]) => sql.includes('LIMIT 1'))).toHaveLength(1);
		await review(month, now);
		expect(long.mock.calls.filter(([sql]) => sql.includes('LIMIT 1'))).toHaveLength(2);
	});

	it('sets a running month against as many days of the month before', async () => {
		const r = await review('2026-12', '2026-12-04T12:00:00Z');
		expect(r.running).toBe(true);
		expect(r.figures).toMatchObject({ distanceM: 40_000, drives: 2, daysDriven: 1 });
		// The drive of 20 November lies past the fourth day.
		expect(r.before).toMatchObject({ period: '2026-11', days: 4, distanceM: 30_000, drives: 2 });
	});

	it('sets a month that is over against the whole month before', async () => {
		const r = await review('2026-11', '2027-01-10T00:00:00Z');
		expect(r.running).toBe(false);
		expect(r.figures.distanceM).toBe(100_000);
		expect(r.before).toMatchObject({ distanceM: 90_000, days: 31 });
	});

	it('compares nothing with a month the records do not cover whole', async () => {
		since = '2026-11-01T06:00:00Z';
		const r = await review('2026-12', '2027-01-10T00:00:00Z');
		expect(r.before).toBeNull();
		expect(r.figures.newCells).toBe(7);
	});

	it('counts no new ground where the records begin inside the period', async () => {
		since = '2026-12-01T00:00:00Z';
		expect((await review('2026-12', '2026-12-04T12:00:00Z')).figures.newCells).toBeNull();
	});

	it('has the days on record only, and the hours per kind of day', async () => {
		const r = await review('2026', '2026-12-31T00:00:00Z');
		expect(r.figures.drives).toBe(6);
		expect(r.days.map((d) => d[0])).toEqual([
			'2026-10-01',
			'2026-11-02',
			'2026-11-03',
			'2026-11-20',
			'2026-12-02'
		]);
		expect(r.days[4][1]).toBe(40_000);
		expect(r.hours.weekday.s[8]).toBe(6 * 3600);
		// From the first record to the 31st of December.
		expect(r.hours.weekday.days + r.hours.weekend.days).toBe(108);
	});

	it('keeps a period that is over and reads a running one again', async () => {
		await review('2026-11', '2027-01-10T00:00:00Z');
		const reads = long.mock.calls.length;
		await review('2026-11', '2027-01-10T00:00:00Z');
		expect(long.mock.calls.length).toBe(reads);
	});
});

describe('the stays of a review', () => {
	it('walks past empty months for the drive before and the one after', async () => {
		const trips = [
			trip('2026-08-20T08:00:00Z', 5, [HOME, WORK]),
			trip('2027-01-05T08:00:00Z', 5, [WORK, HOME])
		];
		since = '2026-08-01T00:00:00Z';
		const answer = long.getMockImplementation()!;
		long.mockImplementation(async (sql: string, p: unknown[]) => {
			if (!sql.includes('g0') || sql.includes('AS hour')) return answer(sql, p);
			const [a, b] = [at(p[3] as string), at(p[4] as string)];
			return { rows: trips.filter((t) => t.started_at >= a && t.started_at < b) };
		});
		const r = await review('2026-11', '2027-02-10T00:00:00Z');
		expect(r.stays).toEqual([
			expect.objectContaining({
				arrived: at('2026-08-20T09:00:00Z'),
				left: at('2027-01-05T08:00:00Z'),
				insideS: 30 * 86_400
			})
		]);
	});

	it('does not keep a period that is over while the device still stands', async () => {
		await review('2026-12', '2027-02-10T00:00:00Z');
		const reads = long.mock.calls.length;
		const r = await review('2026-12', '2027-02-10T00:00:00Z');
		expect(r.stays.at(-1)!.running).toBe(true);
		expect(long.mock.calls.length).toBeGreaterThan(reads);
	});
});

describe('frequentPlaces', () => {
	const drive = (a: [number, number], b: [number, number]) => ({ ends: [a, b] }) as Trip;
	it('puts ends a few metres apart together and drops the rare place', () => {
		const near: [number, number] = [HOME[0] + 0.001, HOME[1]];
		const rare: [number, number] = [9, 46];
		const places = frequentPlaces([
			drive(HOME, WORK),
			drive(WORK, near),
			drive(HOME, WORK),
			drive(HOME, rare)
		]);
		expect(places).toHaveLength(2);
		expect(places[0][0]).toBeCloseTo(HOME[0], 2);
		expect(places[1]).toEqual(WORK);
	});
});

describe('the track', () => {
	const row = (t: number, lon: number) => ({ t, lon, lat: 47 });

	it('codes steps, and breaks between drives and at a silent gap', () => {
		const runs = encodeTrack([
			row(0, 8),
			row(10, 8.001),
			row(2000, 8.002),
			row(2010, 8.003),
			row(2400, 8.2),
			row(2410, 8.201)
		]);
		expect(runs).toEqual([
			[800_000, 4_700_000, 100, 0],
			[800_200, 4_700_000, 100, 0],
			[820_000, 4_700_000, 100, 0]
		]);
	});

	it('takes the next coarser tier when one has too many points', async () => {
		long.mockReset().mockImplementation(async (sql: string) => ({
			rows: sql.includes('d_log2 >= 7')
				? new Array(TRACK_MAX + 1).fill(row(0, 8))
				: [row(0, 8), row(10, 8.01)]
		}));
		const r = await queryReviewTrack('UTC', 'srv', 1, parseReviewPeriod('2026-11')!);
		expect(r.tier).toBe(8);
		expect(r.runs).toHaveLength(1);
	});
});

describe('the MCP tool time_at_places', () => {
	const stay = (day: number, at_ = [8, 47]) => ({
		at: at_,
		arrived: at(`2026-12-0${day}T07:40:00+01:00`),
		left: at(`2026-12-0${day}T17:05:00+01:00`),
		drive: null,
		lengthS: 33_900,
		insideS: 33_900
	});
	const api = vi.fn(async (path: string) => ({
		status: 200,
		data: path.startsWith('/api/devices')
			? [{ serverId: 'srv', id: 1, name: 'Test van' }]
			: path === '/api/places'
				? { places: [{ id: 1, name: 'Work', icon: 'work', lat: 47, lon: 8, radiusM: 300 }] }
				: {
						period: '2026-12',
						from: '2026-12-01',
						to: '2026-12-31',
						running: false,
						since: '2026-01-01',
						stays: [stay(1), stay(2), stay(3), { ...stay(4), left: null, insideS: null }]
					}
	}));

	it('names the places and says when one is usually there, in the asked zone', async () => {
		const r = await callTool(
			'time_at_places',
			{ device: 'srv:1', period: '2026-12', time_zone: 'Europe/Zurich' },
			api
		);
		expect(r.structuredContent).toMatchObject({
			places: [
				{
					name: 'Work',
					total_s: 3 * 33_900,
					stays: 3,
					days: 3,
					usual_weekdays: { arrives: '07:40', leaves: '17:05' },
					usual_weekends: null,
					stays_with_an_end_unknown: 1
				}
			]
		});
	});
});

describe('the MCP tool review', () => {
	const figures = {
		distanceM: 12_345,
		drives: 2,
		drivingS: 600,
		daysDriven: 1,
		longest: null,
		farthestM: null,
		newCells: null,
		busiest: null
	};
	const api = vi.fn(async (path: string) => ({
		status: 200,
		data: path.startsWith('/api/devices')
			? [{ serverId: 'srv', id: 1, name: 'Test van' }]
			: { period: '2026-12', running: true, since: '2026-12-01', figures, before: null }
	}));

	it('answers in km and keeps what is missing missing', async () => {
		const r = await callTool('review', { device: 'srv:1', period: '2026-12' }, api);
		expect(r.structuredContent).toMatchObject({
			distance_km: 12.35,
			still_running: true,
			farthest_from_usual_place_km: null,
			new_cells: null,
			before: null
		});
	});

	it('refuses a period that is none', async () => {
		const r = await callTool('review', { device: 'srv:1', period: 'December' }, api);
		expect(r.isError).toBe(true);
	});
});
