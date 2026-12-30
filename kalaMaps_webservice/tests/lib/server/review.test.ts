import { describe, it, expect, vi, beforeEach } from 'vitest';

const { long, plain, drives, filled } = vi.hoisted(() => ({
	long: vi.fn(),
	plain: vi.fn(),
	drives: vi.fn(),
	filled: vi.fn()
}));
vi.mock('$lib/server/storage/kalamapsDb', () => ({ kmQueryLong: long, kmQuery: plain }));
vi.mock('$lib/server/storage/keptTrips', async (actual) => ({
	...(await actual<typeof import('$lib/server/storage/keptTrips')>()),
	queryTripRows: drives,
	queryDrivesAndQuarters: filled
}));

import {
	TRACK_MAX,
	encodeTrack,
	queryReview,
	queryReviewTrack,
	usualPlace,
	type Trip
} from '$lib/server/storage/review';
import { parseReviewPeriod } from '$lib/shared/review';
import { callTool } from '$lib/server/api/mcpTools';

const at = (iso: string) => Date.parse(iso);
const trip = (start: string, km: number, ends: Trip['ends']) => ({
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
/** The newest position; null: none. */
let seen: string | null;
let trips: typeof TRIPS;
/** Quarter hours beside those of the drives: start, rows, microseconds moving, last fix. */
let others: number[];

const within = (from: Date, to: Date) =>
	trips.filter((t) => t.started_at >= from.getTime() && t.started_at < to.getTime());

/** Drives from `trips` and an hour of moving at each, within the windows asked for. */
beforeEach(() => {
	since = '2026-09-15T00:00:00Z';
	seen = '2027-05-01T00:00:00Z';
	trips = TRIPS;
	others = [];
	plain.mockReset().mockResolvedValue({ rows: [] });
	long.mockReset().mockImplementation(async (sql: string) => {
		if (sql.includes('AS newest')) return { rows: [{ newest: seen && at(seen) }] };
		if (sql.includes('LIMIT 1')) return { rows: [{ t: at(since) }] };
		if (sql.includes('km_device_hour_cells')) return { rows: [{ cur: 7, prev: 4, ever: 11 }] };
		return { rows: [{ m: 1234.4 }] };
	});
	drives.mockReset().mockImplementation(async (_s, _d, from, to) => within(from, to));
	filled.mockReset().mockImplementation(async (_s, _d, from, to, a: number, b: number) => ({
		trips: within(from, to),
		quarters: [
			...within(new Date(a), new Date(b)).flatMap((t) => [t.started_at, 1, 3600e6, t.ended_at]),
			...others
		]
	}));
});

const review = (period: string, now: string) =>
	queryReview('UTC', 'srv', 1, parseReviewPeriod(period)!, new Date(now));

describe('queryReview', () => {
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
		expect([r.hours.weekday.s[8], r.hours.weekday.s[18]]).toEqual([5 * 3600, 3600]);
		// From the first record to the 31st of December.
		expect(r.hours.weekday.days + r.hours.weekend.days).toBe(108);
	});

	it('counts a day whose one row is booked on the row before it', async () => {
		others = [at('2026-11-24T23:45:00Z'), 1, 1_500_000, at('2026-11-25T06:00:00Z')];
		const r = await review('2026-11', '2027-01-10T00:00:00Z');
		expect(r.days.map((d) => d[0])).toContain('2026-11-25');
		expect(r.days.at(-1)).toEqual(['2026-11-25', 0, null]);
		expect(r.hours.weekday.s[23]).toBe(2);
	});
});

describe('the review of the whole record', () => {
	it('runs from the first fix to today, with nothing before and no new ground', async () => {
		const r = await review('all', '2026-12-04T12:00:00Z');
		expect([r.period, r.from, r.to, r.running]).toEqual(['all', '2026-09-15', '2026-12-04', true]);
		expect(r.figures).toMatchObject({ drives: 6, distanceM: 230_000, newCells: null });
		expect(r.before).toBeNull();
		expect(long.mock.calls.some(([sql]) => sql.includes('km_device_hour_cells'))).toBe(false);
		// Read once, from the first day to today, and no drive looked for beyond it.
		expect(filled).toHaveBeenCalledTimes(1);
		expect(drives).not.toHaveBeenCalled();
	});

	it('takes its track from the 1 km tier, over all the years', async () => {
		long.mockResolvedValue({ rows: [] });
		const r = await queryReviewTrack(
			'UTC',
			'srv',
			1,
			parseReviewPeriod('all')!,
			new Date('2026-12-04T12:00:00Z')
		);
		expect(r.tier).toBe(10);
		const [sql, params] = long.mock.calls[0];
		expect(sql).toContain("d_log2 = ANY('{10,");
		expect(params.slice(2)).toEqual(['2000-01-01T00:00:00.000Z', '2026-12-05T00:00:00.000Z']);
	});
});

describe('a part of the track in view', () => {
	it('reads that box alone from the finer tier, and draws no chord across it', async () => {
		long.mockResolvedValue({
			rows: [
				{ t: 0, lon: 8, lat: 47 },
				{ t: 10, lon: 8.01, lat: 47 },
				// Left the box and came back by another side.
				{ t: 400, lon: 8.3, lat: 47.3 },
				{ t: 410, lon: 8.31, lat: 47.3 }
			]
		});
		const r = await queryReviewTrack(
			'UTC',
			'srv',
			1,
			parseReviewPeriod('all')!,
			new Date('2026-12-04T12:00:00Z'),
			{ view: [8, 47, 8.4, 47.4], tier: 2 }
		);
		expect(r.tier).toBe(6);
		expect(r.runs).toHaveLength(2);
		const [sql, params] = long.mock.calls[0];
		expect(sql).toContain('geom && ST_MakeEnvelope($5, $6, $7, $8, 4326)');
		expect(params.slice(4)).toEqual([8, 47, 8.4, 47.4]);
	});
});

describe('the stays of a review', () => {
	it('walks past empty months for the drive before and the one after', async () => {
		trips = [
			trip('2026-08-20T08:00:00Z', 5, [HOME, WORK]),
			trip('2027-04-05T08:00:00Z', 5, [WORK, HOME])
		];
		since = '2026-08-01T00:00:00Z';
		const r = await review('2026-11', '2027-05-10T00:00:00Z');
		expect(r.stays).toEqual([
			expect.objectContaining({
				arrived: at('2026-08-20T09:00:00Z'),
				left: at('2027-04-05T08:00:00Z'),
				insideS: 30 * 86_400
			})
		]);
	});

	it('leaves the last stay open while the device still stands', async () => {
		const r = await review('2026-12', '2027-02-10T00:00:00Z');
		expect(r.stays.at(-1)!.running).toBe(true);
	});

	it('counts that stay to the newest position, not to the end of the period', async () => {
		seen = '2026-12-03T19:00:00Z';
		const r = await review('2026-12', '2027-02-10T00:00:00Z');
		expect(r.stays.at(-1)).toMatchObject({ until: at(seen), lengthS: 86_400 });
	});
});

describe('usualPlace', () => {
	const drive = (a: [number, number], b: [number, number]) => ({ ends: [a, b] }) as Trip;
	it('puts ends a few metres apart together and takes the most frequent place', () => {
		const near: [number, number] = [HOME[0] + 0.001, HOME[1]];
		const at = usualPlace([drive(WORK, HOME), drive(near, WORK), drive(HOME, [9, 46])])!;
		expect(at[0]).toBeCloseTo(HOME[0], 2);
		expect(at[1]).toBe(HOME[1]);
		expect(usualPlace([])).toBeNull();
	});
});

describe('the track', () => {
	const row = (t: number, lon: number) => ({ t, lon, lat: 47 });

	it('codes steps, joins a silence within a drive and breaks between drives', () => {
		const { runs, starts } = encodeTrack([
			row(0, 8),
			row(10, 8.001),
			row(2000, 8.002),
			row(2010, 8.003),
			row(2400, 8.2),
			row(2410, 8.201)
		]);
		expect(runs).toEqual([
			[800_000, 4_700_000, 100, 0],
			[800_200, 4_700_000, 100, 0, 19_700, 0, 100, 0]
		]);
		expect(starts).toEqual([0, 2000]);
	});

	it('keeps the starts in step with the runs where one is too short to draw', () => {
		const { runs, starts } = encodeTrack([
			// Alone: no line, so no start either.
			row(0, 8),
			row(5000, 8.1),
			row(5010, 8.101),
			row(9000, 8.3),
			row(20_000, 8.5),
			row(20_010, 8.501)
		]);
		expect(runs.map((r) => r[0])).toEqual([810_000, 850_000]);
		expect(starts).toEqual([5000, 20_000]);
	});

	it('takes the next coarser tier when one has too many points', async () => {
		long.mockImplementation(async (sql: string) => ({
			rows: sql.includes("d_log2 = ANY('{7,")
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
		until: at(`2026-12-0${day}T17:05:00+01:00`),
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

	it('says up to when a device still there was heard from', async () => {
		const running = { ...stay(4), left: null, running: true, until: at('2026-12-04T09:00:00Z') };
		const r = await callTool('time_at_places', { device: 'srv:1', period: '2026-12' }, async (path) =>
			path === '/api/places' || path.startsWith('/api/devices')
				? api(path)
				: { status: 200, data: { ...(await api(path)).data, stays: [running] } }
		);
		expect(r.structuredContent).toMatchObject({
			places: [{ there_since: expect.any(String), last_position_there: expect.stringContaining('2026-12-04T') }]
		});
	});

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
