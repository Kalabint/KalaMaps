import { describe, it, expect, vi, beforeEach } from 'vitest';

// queryPulseCellDiscovery reaches kalamaps_db only through kmQueryLong. The
// set-diff arithmetic runs in Postgres (NOT IN against a unioned array), so a
// mock cannot exercise it — instead this asserts the WIRING: the window
// boundaries (today / week / prior week) it computes and hands to SQL as
// params, mirroring devices.test.ts's kmQuery mock pattern.
vi.mock('$lib/server/storage/kalamapsDb', () => ({
	kmQueryLong: vi.fn()
}));

import { kmQueryLong } from '$lib/server/storage/kalamapsDb';
import {
	isoDate,
	nextLocalDay,
	zonedMidnight,
	pulseDayLabels,
	queryPulseCellDiscovery,
	pulseWindowBounds,
	queryPulseDays,
	queryPulseTrips,
	queryPulseSeries,
	queryPulseSpeedBands,
	queryPulseFleet,
	splitFleet,
	FLEET_PARTS,
	PULSE_FLEET_SQL,
	PULSE_JIT_ABOVE_COST,
	SEQ_CTE,
	PULSE_DAYS_SQL,
	PULSE_TRIPS_SQL,
	PULSE_SERIES_SQL
} from '$lib/server/storage/pulse';

const kmQueryLongMock = vi.mocked(kmQueryLong);

// The timezone helpers decide where "today" starts and ends. A wrong answer is
// invisible in the aggregate (the numbers still sum correctly) but shifts a
// whole day of activity across the midnight boundary, so they are pinned here
// against known DST transitions rather than trusted.

const ZRH = 'Europe/Zurich';
const NY = 'America/New_York';
const KATH = 'Asia/Kathmandu'; // UTC+05:45, a 45-minute offset
const UTC = 'UTC';

describe('isoDate', () => {
	it('reports the calendar date as seen in the zone, not the UTC one', () => {
		// 23:30 UTC is already the next day in Zurich (UTC+2 in summer).
		const at = new Date('2026-09-26T23:30:00Z');
		expect(isoDate(UTC, at)).toBe('2026-09-26');
		expect(isoDate(ZRH, at)).toBe('2026-09-27');
		// New York is UTC-4, so the same instant is still the previous day there.
		expect(isoDate(NY, at)).toBe('2026-09-26');
	});

	it('handles a zone with a non-hour offset', () => {
		// Kathmandu is UTC+05:45, so the local day flips at 18:15Z, not on the
		// hour — a zone whose boundary no whole-hour offset can express.
		expect(isoDate(KATH, new Date('2026-09-26T18:10:00Z'))).toBe('2026-09-26');
		expect(isoDate(KATH, new Date('2026-09-26T18:20:00Z'))).toBe('2026-09-27');
	});
});

describe('nextLocalDay', () => {
	it('advances the calendar by one, across a month and a year boundary', () => {
		expect(nextLocalDay(ZRH, '2026-09-26')).toBe('2026-09-27');
		expect(nextLocalDay(ZRH, '2026-09-30')).toBe('2026-10-01');
		expect(nextLocalDay(ZRH, '2026-12-31')).toBe('2027-01-01');
		expect(nextLocalDay(ZRH, '2028-02-28')).toBe('2028-02-29'); // leap year
	});

	it('advances one day across a DST transition, never zero and never two', () => {
		// Zurich springs forward 2026-03-29 and falls back 2026-10-25.
		expect(nextLocalDay(ZRH, '2026-03-28')).toBe('2026-03-29');
		expect(nextLocalDay(ZRH, '2026-03-29')).toBe('2026-03-30');
		expect(nextLocalDay(ZRH, '2026-10-24')).toBe('2026-10-25');
		expect(nextLocalDay(ZRH, '2026-10-25')).toBe('2026-10-26');
	});
});

describe('zonedMidnight', () => {
	it('is the instant local midnight in the zone', () => {
		const m = zonedMidnight(ZRH, '2026-09-26')!;
		expect(m.toISOString()).toBe('2026-09-25T22:00:00.000Z'); // CEST = UTC+2
		expect(isoDate(ZRH, m)).toBe('2026-09-26');
		// One minute before local midnight is still the day before.
		expect(isoDate(ZRH, new Date(m.getTime() - 60_000))).toBe('2026-09-25');
	});

	it('is UTC midnight in a UTC zone', () => {
		expect(zonedMidnight(UTC, '2026-09-26')!.toISOString()).toBe('2026-09-26T00:00:00.000Z');
	});

	it('handles a 45-minute offset', () => {
		expect(zonedMidnight(KATH, '2026-09-26')!.toISOString()).toBe('2026-09-25T18:15:00.000Z');
	});

	it('handles a negative half-hour offset', () => {
		expect(zonedMidnight('Asia/Kolkata', '2026-09-26')!.toISOString()).toBe(
			'2026-09-25T18:30:00.000Z'
		);
		expect(zonedMidnight('America/St_Johns', '2026-09-26')!.toISOString()).toBe(
			'2026-09-26T02:30:00.000Z'
		);
	});

	it('lands on the correct offset either side of a DST transition', () => {
		// Zurich is UTC+2 before 2026-10-25 and UTC+1 after it.
		expect(zonedMidnight(ZRH, '2026-10-24')!.toISOString()).toBe('2026-10-23T22:00:00.000Z');
		expect(zonedMidnight(ZRH, '2026-10-25')!.toISOString()).toBe('2026-10-24T22:00:00.000Z');
		expect(zonedMidnight(ZRH, '2026-10-26')!.toISOString()).toBe('2026-10-25T23:00:00.000Z');
		// And on the spring-forward day. Zurich's 2026 transition is at 02:00
		// local, so 2026-03-29 has no 00:00-02:00 local and its midnight is
		// still 23:00Z on the 28th.
		expect(zonedMidnight(ZRH, '2026-03-28')!.toISOString()).toBe('2026-03-27T23:00:00.000Z');
		expect(zonedMidnight(ZRH, '2026-03-29')!.toISOString()).toBe('2026-03-28T23:00:00.000Z');
		expect(zonedMidnight(ZRH, '2026-03-30')!.toISOString()).toBe('2026-03-29T22:00:00.000Z');
	});

	it('rejects a malformed label rather than guessing', () => {
		expect(zonedMidnight(ZRH, 'not-a-date')).toBeNull();
		expect(zonedMidnight(ZRH, '2026-9-6')).toBeNull();
		expect(zonedMidnight(ZRH, '')).toBeNull();
	});
});

describe('pulseDayLabels', () => {
	it('spans exactly the days the window covers, inclusive of both ends', () => {
		const from = zonedMidnight(ZRH, '2026-09-20')!;
		const to = zonedMidnight(ZRH, '2026-09-27')!;
		expect(pulseDayLabels(ZRH, from, to)).toEqual([
			'2026-09-20',
			'2026-09-21',
			'2026-09-22',
			'2026-09-23',
			'2026-09-24',
			'2026-09-25',
			'2026-09-26'
		]);
	});

	it('includes a single day when the window is one day wide', () => {
		const d = zonedMidnight(ZRH, '2026-09-26')!;
		expect(pulseDayLabels(ZRH, d, zonedMidnight(ZRH, '2026-09-27')!)).toEqual(['2026-09-26']);
	});

	it('stays contiguous across a DST transition', () => {
		const from = zonedMidnight(ZRH, '2026-10-23')!;
		const to = zonedMidnight(ZRH, '2026-10-27')!;
		const labels = pulseDayLabels(ZRH, from, to);
		expect(labels).toEqual(['2026-10-23', '2026-10-24', '2026-10-25', '2026-10-26']);
		// Each consecutive pair must be exactly one calendar day.
		for (let i = 1; i < labels.length; i++) {
			expect(nextLocalDay(ZRH, labels[i - 1])).toBe(labels[i]);
		}
	});

	it('stays contiguous across a spring-forward transition', () => {
		const from = zonedMidnight(ZRH, '2026-03-28')!;
		const to = zonedMidnight(ZRH, '2026-03-31')!;
		const labels = pulseDayLabels(ZRH, from, to);
		expect(labels).toEqual(['2026-03-28', '2026-03-29', '2026-03-30']);
	});
});

// Postgres binds and type-checks the parameter list across the WHOLE statement,
// so a gap in the numbering is a RUNTIME failure, not a compile one: the page
// 500s with "could not determine data type of parameter $n" and only for the
// query with the gap. Both statements embed the same SEQ_CTE and share $1-$6,
// so each tail must continue the run without skipping. This is the one that
// actually broke: queryPulseTrips passed MOVING_KMH as $7 while using $8/$9.
describe('pulse SQL parameter numbering', () => {
	/** Every $n referenced, as integers. */
	function params(sql: string): number[] {
		return [...sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]));
	}

	it('references $1-$6 and no higher, so the shared CTE is the only owner', () => {
		expect([...new Set(params(SEQ_CTE))].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6]);
	});

	it.each([
		// PULSE_DAYS_SQL now folds a trip count in (the `trips` field pulse.ts
		// declares must actually be populated), so it shares MIN_TRIP_EXTENT_M with
		// PULSE_TRIPS_SQL's own gate: $8 here, $7 there. PULSE_TRIPS_SQL also takes
		// SPEED_ACC_M as $8.
		['PULSE_DAYS_SQL', PULSE_DAYS_SQL, 8],
		['PULSE_TRIPS_SQL', PULSE_TRIPS_SQL, 8],
		['PULSE_SERIES_SQL', PULSE_SERIES_SQL, 8],
		['PULSE_FLEET_SQL', PULSE_FLEET_SQL, 7]
	])('%s has a contiguous parameter list with no gap', (_name, sql, expectedMax) => {
		const used = [...new Set(params(sql))].sort((a, b) => a - b);
		// Contiguous from 1: a missing $n is exactly the 500 above.
		expect(used).toEqual(Array.from({ length: expectedMax }, (_, i) => i + 1));
	});

	it('leaves the shared CTE intact in both statements, byte for byte', () => {
		// The tails must not re-derive the CTE: a second, edited copy is how
		// the two queries would drift apart silently.
		for (const sql of [PULSE_DAYS_SQL, PULSE_TRIPS_SQL, PULSE_SERIES_SQL]) {
			expect(sql.replace(/\s+/g, ' ').trim().startsWith(SEQ_CTE.replace(/\s+/g, ' ').trim())).toBe(true);
		}
	});

	it('takes every distance from the one definition of a drive', () => {
		// The days, the series and the all-devices list must not count what no
		// drive holds, such as the chord across a silence.
		const rule = /HAVING CASE WHEN piece = '-infinity' THEN max\(reach_m\)[^$]* >= \$\d/;
		for (const sql of [PULSE_DAYS_SQL, PULSE_TRIPS_SQL, PULSE_SERIES_SQL, PULSE_FLEET_SQL]) {
			expect(sql).toMatch(rule);
		}
		for (const sql of [PULSE_DAYS_SQL, PULSE_FLEET_SQL]) {
			expect(sql).toContain('coalesce(d.distance_m, 0)::float8 AS distance_m');
		}
		expect(PULSE_SERIES_SQL).toMatch(/IN \(SELECT [^)]* FROM drives\)/);
	});

	it('returns the trip\'s start and end points from the fixes that are not of a stand', () => {
		// The routine tiles reuse this SQL; a second trip definition would drift.
		for (const col of ['start_lon', 'start_lat', 'end_lon', 'end_lat']) {
			expect(PULSE_TRIPS_SQL).toContain(col);
		}
		expect(PULSE_TRIPS_SQL).toMatch(/array_agg\(end_lat ORDER BY aside\)/);
	});

	it('returns each trip\'s own end instant, not a duration the client re-adds', () => {
		// The map fetches geometry for [startedAt, endedAt], so this is a real
		// output column, not something to reconstruct from startedAt+durationS.
		// Re-adding the duration would drift by however long the last gap ran
		// (a trip can END hours before the day does).
		expect(PULSE_TRIPS_SQL).toMatch(/extract\(epoch FROM ended_at\)\s*\*\s*1000\)\s*::float8 AS ended_at/);
		// duration_s must stay derived from the same two columns, or the two
		// figures can disagree on the same row.
		expect(PULSE_TRIPS_SQL).toMatch(/EXTRACT\(EPOCH FROM \(ended_at - started_at\)\)/);
	});
});

describe('pulseWindowBounds', () => {
	it('covers exactly `days` local days ending today, both bounds local midnights', () => {
		// Midday UTC 2026-09-26 is afternoon in Zurich (UTC+2 in summer).
		const b = pulseWindowBounds(ZRH, 7, new Date('2026-09-26T12:00:00Z'));
		expect(b.today).toBe('2026-09-26');
		expect(b.firstDay).toBe('2026-09-20');
		expect(isoDate(ZRH, b.from)).toBe('2026-09-20');
		expect(isoDate(ZRH, b.to)).toBe('2026-09-27'); // exclusive: today whole
		expect(pulseDayLabels(ZRH, b.from, b.to)).toEqual([
			'2026-09-20',
			'2026-09-21',
			'2026-09-22',
			'2026-09-23',
			'2026-09-24',
			'2026-09-25',
			'2026-09-26'
		]);
	});
	it('keeps every label across a DST transition the window spans', () => {
		// Zurich springs forward 2026-03-29, inside the 7 days ending 2026-03-30.
		const b = pulseWindowBounds(ZRH, 7, new Date('2026-03-30T10:00:00Z'));
		const labels = pulseDayLabels(ZRH, b.from, b.to);
		expect(labels[0]).toBe('2026-03-24');
		expect(labels[labels.length - 1]).toBe('2026-03-30');
		expect(labels).toHaveLength(7);
	});
	it('cuts the day where the zone says, not where UTC does', () => {
		// Kathmandu is UTC+05:45: 18:20Z is already 2026-09-27 local.
		const b = pulseWindowBounds(KATH, 7, new Date('2026-09-26T18:20:00Z'));
		expect(b.today).toBe('2026-09-27');
		expect(isoDate(KATH, b.from)).toBe('2026-09-21');
	});
});

describe('queryPulseCellDiscovery', () => {
	beforeEach(() => {
		kmQueryLongMock.mockReset();
		kmQueryLongMock.mockResolvedValue({
			rows: [{ new_today: '3', new_range: '12', prev_range: '9', total_ever: '406' }],
			rowCount: 1
		} as never);
	});

	it('queries the composite identity, never deviceId alone', async () => {
		await queryPulseCellDiscovery('cf008b929030', 30, 'Europe/Zurich', '2026-09-26');
		const [, params] = kmQueryLongMock.mock.calls[0];
		expect(params?.[0]).toBe('cf008b929030');
		expect(params?.[1]).toBe(30);
	});

	it('derives the range and prior-range boundaries as equal-length windows ending on today', async () => {
		// Default 7: 2026-09-26 minus 6 days = 2026-09-20 (the range), minus 7 more = 2026-09-13.
		await queryPulseCellDiscovery('cf008b929030', 30, 'Europe/Zurich', '2026-09-26');
		const [, params] = kmQueryLongMock.mock.calls[0];
		expect(params?.[2]).toBe('2026-09-26'); // today
		expect(params?.[3]).toBe('2026-09-20'); // range start
		expect(params?.[4]).toBe('2026-09-13'); // prior range start
	});

	it('walks the prior window back by the chosen length, not a fixed 7', async () => {
		// 14 days ending 2026-09-26: start 2026-09-13, and 14 more days before that = 2026-08-30.
		await queryPulseCellDiscovery('cf008b929030', 30, 'Europe/Zurich', '2026-09-26', 14);
		const [, params] = kmQueryLongMock.mock.calls[0];
		expect(params?.[3]).toBe('2026-09-13');
		expect(params?.[4]).toBe('2026-08-30');
	});

	it('maps the row through to the typed result, coercing string counts', async () => {
		const r = await queryPulseCellDiscovery('cf008b929030', 30, 'Europe/Zurich', '2026-09-26');
		expect(r).toEqual({ newToday: 3, newRange: 12, prevRange: 9, totalEver: 406 });
	});

	it('defaults to zero when the device has no rows at all', async () => {
		kmQueryLongMock.mockResolvedValueOnce({ rows: [], rowCount: 0 } as never);
		const r = await queryPulseCellDiscovery('cf008b929030', 999, 'Europe/Zurich', '2026-09-26');
		expect(r).toEqual({ newToday: 0, newRange: 0, prevRange: 0, totalEver: 0 });
	});
});

describe('pulse queries keep JIT off below PULSE_JIT_ABOVE_COST', () => {
	const from = new Date('2026-09-01T00:00:00Z');
	const to = new Date('2026-09-08T00:00:00Z');
	beforeEach(() => {
		kmQueryLongMock.mockReset();
		kmQueryLongMock.mockResolvedValue({ rows: [], rowCount: 0 } as never);
	});

	it('is 30M, the 90 d fleet plan', () => {
		expect(PULSE_JIT_ABOVE_COST).toBe(30_000_000);
	});

	it.each([
		['queryPulseDays', () => queryPulseDays('UTC', 's', [1], from, to)],
		['queryPulseFleet', () => queryPulseFleet('UTC', 's', [1], from, to)],
		['queryPulseTrips', () => queryPulseTrips('UTC', 's', 1, from, to)],
		['queryPulseSeries', () => queryPulseSeries('UTC', 's', 1, from, to)],
		['queryPulseSpeedBands', () => queryPulseSpeedBands('UTC', 's', 1, from, to)]
	])('%s passes jitAboveCost', async (_n, run) => {
		await run();
		expect(kmQueryLongMock.mock.calls[0][2]).toEqual({ jitAboveCost: PULSE_JIT_ABOVE_COST });
	});
});

describe('the all-devices read', () => {
	const from = new Date('2026-09-01T00:00:00Z');
	const to = new Date('2026-09-08T00:00:00Z');
	const ids = (n: number) => Array.from({ length: n }, (_, i) => 1000 + i);
	beforeEach(() => {
		kmQueryLongMock.mockReset();
		kmQueryLongMock.mockResolvedValue({ rows: [], rowCount: 0 } as never);
	});

	it.each([
		[0, 0],
		[1, 1],
		[4, 4],
		[31, 31],
		[32, 32],
		[189, 32]
	])('%i devices run %i statements, every id exactly once', async (n, statements) => {
		await queryPulseFleet('UTC', 's', ids(n), from, to);
		expect(kmQueryLongMock).toHaveBeenCalledTimes(statements);
		const sent = kmQueryLongMock.mock.calls.flatMap((c) => c[1]![2] as number[]);
		expect(sent.sort((a, b) => a - b)).toEqual(ids(n));
		expect(splitFleet(ids(n))).toHaveLength(statements);
	});

	it('runs at most FLEET_PARTS statements at once', async () => {
		let running = 0;
		let most = 0;
		kmQueryLongMock.mockImplementation((async () => {
			most = Math.max(most, ++running);
			await Promise.resolve();
			running--;
			return { rows: [] };
		}) as never);
		await queryPulseFleet('UTC', 's', ids(100), from, to);
		expect(most).toBe(FLEET_PARTS);
	});

	it('passes zone, server, ids, bounds, trip gap and trip extent as $1-$7', async () => {
		await queryPulseFleet(ZRH, 's', [7], from, to);
		expect(kmQueryLongMock.mock.calls[0][0]).toBe(PULSE_FLEET_SQL);
		expect(kmQueryLongMock.mock.calls[0][1]).toEqual([
			ZRH,
			's',
			[7],
			from.toISOString(),
			to.toISOString(),
			900,
			200
		]);
	});

	it('joins the statements and has no movingS or trips', async () => {
		kmQueryLongMock.mockImplementation(
			async (_sql, params) =>
				({
					rows: [
						{
							server_id: 's',
							deviceid: String((params![2] as number[])[0]),
							day: '2026-09-02',
							distance_m: null,
							rows: 1,
							last_fix_ms: 5
						}
					]
				}) as never
		);
		const r = await queryPulseFleet('UTC', 's', ids(100), from, to);
		expect(r.map((c) => c.deviceId)).toEqual(ids(32));
		expect(r[0]).toEqual({
			serverId: 's',
			deviceId: 1000,
			day: '2026-09-02',
			distanceM: 0,
			rows: 1,
			lastFixMs: 5
		});
	});
});
