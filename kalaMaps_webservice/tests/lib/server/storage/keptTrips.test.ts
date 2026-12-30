import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { long, plain } = vi.hoisted(() => ({ long: vi.fn(), plain: vi.fn() }));
vi.mock('$lib/server/storage/kalamapsDb', () => ({ kmQueryLong: long, kmQuery: plain }));

import { queryDrivesAndQuarters, queryKeptFleet, queryKeptPulse, queryKeptTrips, queryTripRows } from '$lib/server/storage/keptTrips';
import {
	PULSE_FLEET_SQL,
	PULSE_SERIES_SQL,
	PULSE_SLOTS_SQL,
	PULSE_TRIPS_SQL
} from '$lib/server/storage/pulse';
import { KEEP_SQL, KEPT_SQL } from '$lib/server/storage/keptDays';

const at = (iso: string) => Date.parse(iso);
const text = (iso: string) => iso.replace('T', ' ').replace('Z', '');
const drive = (start: string, end: string) => ({
	day: start.slice(0, 10),
	started_at: at(start),
	ended_at: at(end),
	duration_s: (at(end) - at(start)) / 1000,
	distance_m: 1000,
	max_kmh: 50,
	start_lat: 1,
	start_lon: 2,
	end_lat: 3,
	end_lon: 4
});
/** The second one runs over midnight, so the day after it is cut where the next run starts. */
const DRIVES = [
	drive('2026-03-01T08:00:00Z', '2026-03-01T09:00:00Z'),
	drive('2026-03-01T23:50:00Z', '2026-03-02T00:30:00Z'),
	drive('2026-03-02T07:00:00Z', '2026-03-02T07:30:00Z'),
	drive('2026-03-03T07:00:00Z', '2026-03-03T07:30:00Z')
];
/** The window's start and the first run of each later day, with the row before it. */
const PARTS = [
	{ at: '2026-03-01 00:00:00', ms: at('2026-03-01T00:00:00Z'), prev: null, prev_ms: null },
	...[
		['2026-03-02T07:00:00Z', '2026-03-02T00:30:00Z'],
		['2026-03-03T07:00:00Z', '2026-03-02T07:30:00Z']
	].map(([cut, prev]) => ({ at: text(cut), ms: at(cut), prev: text(prev), prev_ms: at(prev) }))
];
const CUTS = PARTS.slice(1);
/** How many rows each part holds, as the database would count them. */
let counts: number[];
const FROM = new Date('2026-03-01T00:00:00Z');
const TO = new Date('2026-03-04T00:00:00Z');
const ms = (s: string) => at(s.includes('T') ? s : `${s.replace(' ', 'T')}Z`);

/** The windows of the drive statements run so far. */
const reads = () =>
	long.mock.calls
		.filter(([sql]) => sql === PULSE_TRIPS_SQL)
		.map(([, p]) => [p[3], p[4]] as [string, string]);
const starts = async () => (await queryTripRows('s', 1, FROM, TO)).map((t) => t.started_at);

/** km_kept_days, by its key: what a row answers for and its value as it was written. */
const table = new Map<string, { match: string; value: string }>();
const stored = (kind: string) => [...table.keys()].filter((k) => k.split('|')[2] === kind);
function keepRows(p: unknown[]) {
	const [server, device, kind, version, head, to, from, prev, stamp, , value] = p as unknown[][];
	(head as boolean[]).forEach((h, i) =>
		table.set([server, device, kind, h, to[i]].join('|'), {
			match: [from[i], prev[i], stamp[i], version].join('|'),
			value: value[i] as string
		})
	);
	return { rows: [] };
}
function keptRows(p: unknown[]) {
	const [server, devices, kinds, heads, to, from, prev, stamp, version] = p as unknown[][];
	return {
		rows: devices.flatMap((device, i) => {
			const row = table.get([server, device, kinds[i], heads[i], to[i]].join('|'));
			return row?.match === [from[i], prev[i], stamp[i], version].join('|')
				? [{ n: i + 1, value: JSON.parse(row.value) }]
				: [];
		})
	};
}

/** A row a fix: each drive's start and end, with a minute moving and 500 m at its start. */
const FIXES = DRIVES.flatMap((d) => [
	{ t: d.started_at, us: 60e6, m: 500 },
	{ t: d.ended_at, us: 0, m: null }
]);
const QUARTER = 15 * 60_000;
/** The part of `starts` an instant lies in, from 1; 0 before the first. */
const partOf = (starts: unknown, t: number) => (starts as string[]).filter((s) => ms(s) <= t).length;
const inRead = (p: unknown[]) => (t: number) => t >= ms(p[3] as string) && t < ms(p[4] as string);
const slotRows = (p: unknown[]) =>
	FIXES.filter((f) => inRead(p)(f.t) && partOf(p[6], f.t)).map((f) => ({
		part: partOf(p[6], f.t),
		t: Math.floor(f.t / QUARTER) * QUARTER,
		rows: 1,
		band_0: f.us,
		last_fix_ms: f.t
	}));
const seriesRows = (p: unknown[]) =>
	FIXES.filter((f) => f.m !== null && inRead(p)(f.t) && partOf(p[8], f.t)).map((f) => ({
		part: partOf(p[8], f.t),
		t: Math.floor(f.t / 300_000) * 300_000,
		m: f.m
	}));
const fleetRows = (p: unknown[]) => [
	...FIXES.filter((f) => inRead(p)(f.t) && partOf(p[0], f.t)).map((f) => ({
		part: partOf(p[0], f.t),
		t: Math.floor(f.t / QUARTER) * QUARTER,
		rows: 1,
		last_fix_ms: f.t,
		m: null
	})),
	...DRIVES.filter((d) => inRead(p)(d.started_at)).map((d) => ({
		part: null,
		t: d.started_at,
		m: d.distance_m
	}))
];

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date('2026-04-01T00:00:00Z'));
	table.clear();
	plain
		.mockReset()
		.mockImplementation(async (sql: string, p: unknown[]) =>
			sql === KEEP_SQL ? keepRows(p) : { rows: [] }
		);
	counts = [10, 10, 0];
	long.mockReset().mockImplementation(async (sql: string, p: unknown[]) => {
		if (sql === KEPT_SQL) return keptRows(p);
		if (sql === PULSE_SLOTS_SQL) return { rows: slotRows(p) };
		if (sql === PULSE_SERIES_SQL) return { rows: seriesRows(p) };
		if (sql === PULSE_FLEET_SQL) return { rows: fleetRows(p) };
		if (sql !== PULSE_TRIPS_SQL)
			return {
				rows: (p[1] as number[]).flatMap((id) =>
					PARTS.map((part, i) => ({ ...part, id: String(id), n: String(counts[i]), h: '1' }))
				)
			};
		return {
			rows: DRIVES.filter(
				(t) => t.started_at >= ms(p[3] as string) && t.started_at < ms(p[4] as string)
			)
		};
	});
});
afterEach(() => vi.useRealTimers());

describe('queryTripRows', () => {
	const all = DRIVES.map((d) => d.started_at);

	it('reads once, then only what ends at no cut, from the row before the cut', async () => {
		expect(await starts()).toEqual(all);
		expect(reads()).toEqual([[FROM.toISOString(), TO.toISOString()]]);
		long.mockClear();
		expect(await starts()).toEqual(all);
		expect(reads()).toEqual([[CUTS[1].prev, TO.toISOString()]]);
	});

	it('has a drive over a day edge whole and once, however the parts are held', async () => {
		// Holds the middle part only, so that the one before it is read on its own.
		await queryTripRows('s', 1, new Date('2026-03-02T01:00:00Z'), TO);
		const rows = await queryTripRows('s', 1, FROM, TO);
		expect(rows.map((t) => t.started_at)).toEqual(all);
		expect(rows[1].ended_at).toBe(at('2026-03-02T00:30:00Z'));
	});

	it('reads a part again at once when its rows are others', async () => {
		await starts();
		counts[1]++;
		long.mockClear();
		expect(await starts()).toEqual(all);
		expect(reads()).toEqual([[CUTS[0].prev, TO.toISOString()]]);
	});

	it('does not read back past the start of the window', async () => {
		await starts();
		long.mockClear();
		// The row before the first cut lies before this window.
		await queryTripRows('s', 1, new Date('2026-03-02T01:00:00Z'), TO);
		expect(reads()).toEqual([['2026-03-02T01:00:00.000Z', TO.toISOString()]]);
		long.mockClear();
		await queryTripRows('s', 1, new Date('2026-03-02T01:00:00Z'), TO);
		expect(reads()).toEqual([[CUTS[1].prev, TO.toISOString()]]);
	});

	it('stores the closed parts only, and finds them after a restart', async () => {
		await starts();
		expect(stored('d')).toEqual([
			`s|1|d|true|${CUTS[0].at}`,
			`s|1|d|false|${CUTS[1].at}`
		]);
		vi.setSystemTime(Date.now() + 30 * 86_400_000);
		vi.resetModules();
		const restarted = await import('$lib/server/storage/keptTrips');
		long.mockClear();
		const rows = await restarted.queryTripRows('s', 1, FROM, TO);
		expect(rows.map((t) => t.started_at)).toEqual(all);
		expect(reads()).toEqual([[CUTS[1].prev, TO.toISOString()]]);
	});

	it('keeps one part that starts a window per cut, whatever start is asked for', async () => {
		await queryTripRows('s', 1, new Date('2026-03-01T01:00:00Z'), TO);
		await queryTripRows('s', 1, new Date('2026-03-01T02:00:00Z'), TO);
		expect(stored('d')).toHaveLength(2);
		long.mockClear();
		await queryTripRows('s', 1, new Date('2026-03-01T02:00:00Z'), TO);
		expect(reads()).toHaveLength(1);
	});

	it('answers when the store can be neither read nor written', async () => {
		plain.mockRejectedValue(new Error('read-only'));
		const answer = long.getMockImplementation()!;
		long.mockImplementation(async (sql: string, p: unknown[]) => {
			if (sql === KEPT_SQL) throw new Error('no such table');
			return answer(sql, p);
		});
		expect(await starts()).toEqual(all);
		expect(await starts()).toEqual(all);
	});

	it('reads a part once for two who ask at once over different windows', async () => {
		const [a, b] = await Promise.all([
			queryTripRows('s', 1, FROM, TO),
			queryTripRows('s', 1, FROM, new Date('2026-03-03T12:00:00Z'))
		]);
		expect(a).toEqual(b);
		// The second reads only what ends at no cut.
		expect(reads()).toEqual([
			[FROM.toISOString(), TO.toISOString()],
			[CUTS[1].prev, '2026-03-03T12:00:00.000Z']
		]);
	});

	it('keeps each device to itself', async () => {
		await starts();
		long.mockClear();
		await queryTripRows('s', 2, FROM, TO);
		expect(reads()).toEqual([[FROM.toISOString(), TO.toISOString()]]);
	});

	it('gives each viewer the day in their own zone from the same kept drives', async () => {
		const days = async (tz: string) =>
			(await queryKeptTrips(tz, 's', 1, FROM, TO)).map((t) => t.day);
		expect(await days('UTC')).toContain('2026-03-01');
		long.mockClear();
		expect((await days('Pacific/Auckland'))[1]).toBe('2026-03-02');
		expect(reads()).toHaveLength(1);
	});
});

describe('the figures of Pulse', () => {
	const pulse = (tz = 'UTC') => queryKeptPulse(tz, 's', 1, FROM, TO);

	it('adds up the parts to days, series and bands, cutting the drives once', async () => {
		const figures = await pulse();
		expect(figures.byDay.map((d) => [d.day, d.trips, d.distanceM, d.rows, d.movingS])).toEqual([
			['2026-03-01', 2, 2000, 3, 120],
			['2026-03-02', 1, 1000, 3, 60],
			['2026-03-03', 1, 1000, 2, 60]
		]);
		expect(figures.series.map(([, m]) => m)).toEqual([500, 500, 500, 500]);
		expect(figures.speedBands[0].seconds).toBe(240);
		expect(reads()).toHaveLength(1);
	});

	it('reads only the open part again, and no drives that are kept', async () => {
		const first = await pulse();
		long.mockClear();
		expect(await pulse()).toEqual(first);
		expect(reads()).toEqual([[CUTS[1].prev, TO.toISOString()]]);
		// Trips another view has read are not cut a second time.
		table.clear();
		await queryTripRows('s', 1, FROM, TO);
		long.mockClear();
		await pulse();
		expect(reads()).toEqual([[CUTS[1].prev, TO.toISOString()]]);
	});

	it('names the days in the zone of who looks, from the same kept parts', async () => {
		await pulse();
		long.mockClear();
		const east = await pulse('Pacific/Auckland');
		expect(east.byDay.find((d) => d.day === '2026-03-02')!.trips).toBe(2);
		expect(reads()).toHaveLength(1);
	});

	it('reads nothing for a device whose parts hold no row', async () => {
		const answer = long.getMockImplementation()!;
		long.mockImplementation(async (sql: string, p: unknown[]) => {
			const r = await answer(sql, p);
			if (sql.includes('WITH device'))
				for (const row of r.rows) row.empty = row.id === '2';
			return r;
		});
		const list = await queryKeptFleet('UTC', 's', [1, 2], FROM, TO);
		expect(new Set(list.map((d) => d.deviceId))).toEqual(new Set([1]));
		const read = long.mock.calls.filter(([sql]) => sql === PULSE_FLEET_SQL);
		expect(read.map(([, p]) => p[2])).toEqual([[1]]);
	});

	it('gives the list of all devices from one cut statement, then only open parts', async () => {
		const list = () => queryKeptFleet('UTC', 's', [1, 2], FROM, TO);
		const first = await list();
		expect(first.map((d) => [d.deviceId, d.day, d.distanceM, d.rows])).toEqual(
			[1, 2].flatMap((id) => [
				[id, '2026-03-01', 2000, 3],
				[id, '2026-03-02', 1000, 3],
				[id, '2026-03-03', 1000, 2]
			])
		);
		long.mockClear();
		expect(await list()).toEqual(first);
		const sqls = long.mock.calls.map(([sql]) => sql);
		// The cuts and what is stored, each in one statement.
		expect(sqls.filter((sql) => sql !== PULSE_FLEET_SQL)).toHaveLength(2);
		expect(long.mock.calls.filter(([sql]) => sql === PULSE_FLEET_SQL).map(([, p]) => p[3])).toEqual([
			CUTS[1].prev,
			CUTS[1].prev
		]);
	});
});

describe('the drives and quarter hours of a review', () => {
	it('gives the quarters of the parts that touch their window, all drives beside them', async () => {
		const all = await queryDrivesAndQuarters('s', 1, FROM, TO, FROM.getTime(), TO.getTime());
		expect(all.trips.map((t) => t.started_at)).toEqual(DRIVES.map((d) => d.started_at));
		expect(all.quarters).toHaveLength(FIXES.length * 4);
		const last = await queryDrivesAndQuarters('s', 1, FROM, TO, ms(CUTS[1].at), TO.getTime());
		expect(last.trips).toEqual(all.trips);
		expect(last.quarters).toEqual(all.quarters.slice(-8));
	});
});

describe('a long read', () => {
	const DAY = 86_400_000;
	const first = Date.parse('2025-01-01T00:00:00Z');
	const from = new Date(first);
	const to = new Date('2026-01-01T00:00:00Z');
	const stamped = (ms: number) => new Date(ms).toISOString();
	/** A cut every 30 days, each with the row an hour before it. */
	const cuts = Array.from({ length: 12 }, (_, i) => {
		const t = first + i * 30 * DAY;
		return {
			id: '1',
			at: stamped(t),
			ms: t,
			prev: i ? stamped(t - 3_600_000) : null,
			prev_ms: i ? t - 3_600_000 : null,
			n: '1',
			h: '1'
		};
	});
	let running: number;
	let most: number;
	let failing: string | null;

	beforeEach(() => {
		running = most = 0;
		failing = null;
		long.mockReset().mockImplementation(async (sql: string, p: unknown[]) => {
			if (sql === KEPT_SQL) return keptRows(p);
			if (sql !== PULSE_TRIPS_SQL) return { rows: cuts };
			most = Math.max(most, ++running);
			await new Promise((done) => setTimeout(done, 1));
			running--;
			if (p[4] === failing) throw new Error('timeout');
			return { rows: [] };
		});
	});

	it('goes in pieces of at most PIECE_DAYS, two at a time', async () => {
		await queryTripRows('s', 1, from, to);
		for (const [a, b] of reads())
			expect(Date.parse(b as string) - Date.parse(a as string)).toBeLessThanOrEqual(91 * DAY);
		expect(reads().length).toBeGreaterThan(4);
		expect(most).toBe(2);
	});

	it('keeps the pieces that arrived, so that a retry reads only the rest', async () => {
		failing = cuts[6].at;
		await expect(queryTripRows('s', 1, from, to)).rejects.toThrow('timeout');
		await new Promise((done) => setTimeout(done, 30));
		const before = reads();
		failing = null;
		long.mockClear();
		await queryTripRows('s', 1, from, to);
		// The piece that failed, and the open part.
		expect(reads()).toHaveLength(2);
		expect(before).toContainEqual(reads()[0]);
	});
});
