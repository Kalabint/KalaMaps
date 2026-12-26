import { describe, it, expect } from 'vitest';
import {
	buildShare,
	jsd,
	routineScore,
	usualRange,
	blockScores,
	hourlyScores,
	usualPlaces,
	clusterPoints,
	tripEnds,
	tripsVsUsual,
	computeRoutine,
	baselineThin,
	lengthBin,
	median,
	DAY_MS,
	type HourRow,
	type RoutineTrip
} from '$lib/utils/pulseRoutine';

const H = 3_600_000;
const NOW = Date.UTC(2026, 11, 6, 23);
const hours = (from: number, n: number, cells: (i: number) => string[]): HourRow[] =>
	Array.from({ length: n }, (_, i) => ({ t: from + i * H, cells: cells(i) }));

describe('buildShare', () => {
	it('splits each logged hour over its cells, not one count per cell-hour', () => {
		const rows: HourRow[] = [
			{ t: 0, cells: ['home'] },
			{ t: H, cells: ['a', 'b', 'c', 'd'] }
		];
		const { share, hours: n } = buildShare(rows, 0, 10 * H);
		expect(n).toBe(2);
		expect(share.get('home')).toBe(1);
		expect(share.get('a')).toBeCloseTo(0.25);
		let sum = 0;
		for (const v of share.values()) sum += v;
		expect(sum).toBeCloseTo(2);
	});

	it('takes [from, to) and skips empty rows', () => {
		const rows: HourRow[] = [
			{ t: 0, cells: ['a'] },
			{ t: H, cells: ['a'] },
			{ t: 2 * H, cells: [] }
		];
		expect(buildShare(rows, 0, H).hours).toBe(1);
		expect(buildShare(rows, 0, 3 * H).hours).toBe(2);
	});
});

describe('jsd', () => {
	const m = (o: Record<string, number>) => new Map(Object.entries(o));
	it('is 0 for equal shares, whatever their scale', () => {
		expect(jsd(m({ a: 1, b: 3 }), m({ a: 10, b: 30 }))).toBeCloseTo(0, 12);
	});
	it('is 1 (base 2) for disjoint shares', () => {
		expect(jsd(m({ a: 1 }), m({ b: 5 }))).toBeCloseTo(1, 12);
	});
	it('matches a hand-computed value', () => {
		// P = (1, 0), Q = (1/2, 1/2): M = (3/4, 1/4)
		// JSD = 0.5*log2(4/3) + 0.5*(0.5*log2(2/3) + 0.5*log2(2))
		const expected = 0.5 * Math.log2(4 / 3) + 0.25 * Math.log2(2 / 3) + 0.25;
		expect(jsd(m({ a: 1 }), m({ a: 1, b: 1 }))).toBeCloseTo(expected, 12);
		expect(expected).toBeCloseTo(0.3113, 4);
	});
	it('is symmetric and NaN for an empty side', () => {
		const p = m({ a: 2, b: 1 });
		const q = m({ b: 1, c: 4 });
		expect(jsd(p, q)).toBeCloseTo(jsd(q, p), 12);
		expect(jsd(p, new Map())).toBeNaN();
	});
});

describe('routineScore thin rules', () => {
	const w0 = NOW - 7 * DAY_MS;
	const b0 = w0 - 56 * DAY_MS;
	const full = (cells: string[]) => hours(b0, 56 * 24, () => cells);

	it('is 1 - JSD, 1 for an identical pattern', () => {
		const rows = [...full(['home']), ...hours(w0, 7 * 24, () => ['home'])];
		const r = routineScore(rows, [w0, NOW], [b0, w0]);
		expect(r.score).toBeCloseTo(1);
		expect(r.hoursW).toBe(168);
		expect(r.hoursB).toBe(1344);
		expect(r.usualHours).toBe(168);
	});
	it('is 0 for an entirely different place', () => {
		const rows = [...full(['home']), ...hours(w0, 7 * 24, () => ['away'])];
		expect(routineScore(rows, [w0, NOW], [b0, w0]).score).toBeCloseTo(0);
	});
	it('is null below 10 logged hours in W', () => {
		const rows = [...full(['home']), ...hours(w0, 9, () => ['home'])];
		expect(routineScore(rows, [w0, NOW], [b0, w0]).score).toBeNull();
		const ok = [...full(['home']), ...hours(w0, 84, () => ['home'])];
		expect(routineScore(ok, [w0, NOW], [b0, w0]).score).not.toBeNull();
	});
	it('is null below half the usual hours per week', () => {
		const rows = [...full(['home']), ...hours(w0, 83, () => ['home'])];
		expect(routineScore(rows, [w0, NOW], [b0, w0]).score).toBeNull();
	});
	it('is null with under 80 baseline hours', () => {
		const rows = [...hours(b0, 79, () => ['home']), ...hours(w0, 20, () => ['home'])];
		expect(routineScore(rows, [w0, NOW], [b0, w0]).score).toBeNull();
		const rows80 = [...hours(b0, 80, () => ['home']), ...hours(w0, 20, () => ['home'])];
		expect(routineScore(rows80, [w0, NOW], [b0, w0]).score).not.toBeNull();
	});
});

describe('usualRange', () => {
	it('reports min/median/max over the earlier weeks that have a score', () => {
		const start = NOW - 119 * DAY_MS;
		// Every week at the same place, except the week k=3 spent elsewhere.
		const away0 = NOW - 7 * 4 * DAY_MS;
		const rows = hours(start, 119 * 24, (i) => {
			const t = start + i * H;
			return t >= away0 && t < away0 + 7 * DAY_MS ? ['away'] : ['home'];
		});
		const r = usualRange(rows, NOW)!;
		expect(r.n).toBe(8);
		expect(r.max).toBeCloseTo(1);
		expect(r.min).toBeLessThan(0.5);
		expect(r.median).toBeGreaterThan(0.9);
	});
	it('skips thin weeks and is null with no scored week', () => {
		expect(usualRange([], NOW)).toBeNull();
		const rows = hours(NOW - 119 * DAY_MS, 119 * 24, () => ['home']).filter(
			(r) => r.t < NOW - 7 * 3 * DAY_MS
		);
		const r = usualRange(rows, NOW)!;
		expect(r.n).toBeLessThan(8);
	});
	it('median of an even count averages the middle pair', () => {
		expect(median([1, 2, 3, 10])).toBe(2.5);
		expect(median([])).toBeNull();
	});
});

describe('blockScores', () => {
	it('uses local hour, with its own thin rule and possible hours', () => {
		const w0 = NOW - 7 * DAY_MS;
		const b0 = w0 - 56 * DAY_MS;
		// Local = UTC + 5 for the test: block 0-6 holds UTC 19..24 and 0..1.
		const localHour = (t: number) => (new Date(t).getUTCHours() + 5) % 24;
		const rows = [
			...hours(b0, 56 * 24, () => ['home']),
			...hours(w0, 7 * 24, (i) => (localHour(w0 + i * H) >= 12 && localHour(w0 + i * H) < 18 ? ['away'] : ['home']))
		];
		const bs = blockScores(rows, [w0, NOW], [b0, w0], localHour);
		expect(bs.map((b) => b.possible)).toEqual([42, 42, 42, 42]);
		expect(bs.map((b) => b.hoursW)).toEqual([42, 42, 42, 42]);
		expect(bs[0].score).toBeCloseTo(1);
		expect(bs[2].score).toBeCloseTo(0);
		const thin = blockScores(rows.filter((r) => r.t < w0 + 3 * H), [w0, NOW], [b0, w0], localHour);
		expect(thin.every((b) => b.score === null)).toBe(true);
	});
});

describe('hourlyScores', () => {
	it('scores one hour against its hour-of-day baseline; missing stays null', () => {
		const w0 = Date.UTC(2026, 11, 1);
		const w1 = w0 + 2 * DAY_MS;
		const b0 = w0 - 56 * DAY_MS;
		const utcH = (t: number) => new Date(t).getUTCHours();
		const day = (t: number) => new Date(t).toISOString().slice(0, 10);
		const rows: HourRow[] = hours(b0, 56 * 24, () => ['home']).concat(
			hours(w0, 48, (i) => (i === 3 ? ['away'] : i === 5 ? [] : ['home'])).filter((_, i) => i !== 7)
		);
		const r = hourlyScores(rows, [w0, w1], [b0, w0], utcH, day);
		expect(r.days).toEqual(['2026-12-01', '2026-12-02']);
		expect(r.scores[0][2]).toBeCloseTo(1);
		expect(r.scores[0][3]).toBeCloseTo(0);
		expect(r.scores[0][5]).toBeNull();
		expect(r.scores[0][7]).toBeNull();
		expect(r.unscored).toEqual([]);
		const thin = hourlyScores(rows.filter((x) => x.t >= w0), [w0, w1], [b0, w0], utcH, day);
		expect(thin.scores.flat().every((v) => v === null)).toBe(true);
		// Every logged hour is listed; the empty one (5) and the missing one (7) are not.
		expect(thin.unscored).toHaveLength(46);
		expect(thin.unscored).toContainEqual([0, 3]);
		expect(thin.unscored).toContainEqual([1, 5]);
		expect(thin.unscored).not.toContainEqual([0, 5]);
		expect(thin.unscored).not.toContainEqual([0, 7]);
	});
});

describe('usualPlaces', () => {
	it('takes cells by share until 90% is reached', () => {
		const B = new Map([
			['a', 50],
			['b', 30],
			['c', 10],
			['d', 5],
			['e', 5]
		]);
		const W = new Map([
			['a', 1],
			['e', 1]
		]);
		const u = usualPlaces(B, W)!;
		// 50 + 30 + 10 = 90% -> stop before d.
		expect(u.size).toBe(3);
		expect(u.visited).toBe(1);
		expect(u.top[0]).toBeCloseTo(0.5);
		expect(u.top[1]).toBeCloseTo(0.3);
		expect(usualPlaces(new Map(), W)).toBeNull();
	});
});

describe('clustering and trip ends', () => {
	// 0.001 deg lat = 111 m.
	const at = (dLat: number): [number, number] => [8, 47 + dLat];
	it('clusters greedily around the first point, in order', () => {
		const ps = clusterPoints([at(0), at(0.002), at(0.0035), at(0.0036)]);
		// 0.002 = 222 m joins; 0.0035 = 389 m from the centre founds a new place;
		// 0.0036 joins that one.
		expect(ps.map((p) => p.ends)).toEqual([2, 2]);
	});
	it('counts W trip ends near a place with at least two baseline points', () => {
		const trip = (s: number, e: number, t = 0): RoutineTrip => ({
			startedAt: t,
			distanceM: 5000,
			startLon: 8,
			startLat: 47 + s,
			endLon: 8,
			endLat: 47 + e
		});
		const B = [trip(0, 0.05, 1), trip(0.0005, 0.05, 2), trip(0, 0.2, 3)];
		const W = [trip(0.1, 0.0002), trip(0.1, 0.3), trip(0.1, 0.0501)];
		const r = tripEnds(W, B);
		// Places: A (3 starts/ends), B (2), singles C (0.2) excluded.
		expect(r.known).toBe(2);
		expect(r.endsKnown).toBe(2);
		expect(r.tripsW).toBe(3);
		expect(r.top.slice(0, 2)).toEqual([3, 2]);
	});
	it('gives nodes, edges between them and trips leaving to nowhere', () => {
		const trip = (s: number, e: number, t = 0): RoutineTrip => ({
			startedAt: t,
			distanceM: 5000,
			startLon: 8,
			startLat: 47 + s,
			endLon: 8,
			endLat: 47 + e
		});
		// A at 0 (3 baseline points), B at 0.05 (2); 0.5 is no place.
		const B = [trip(0, 0.05, 1), trip(0, 0.05, 2), trip(0, 0, 3)];
		const W = [trip(0, 0.05), trip(0.05, 0), trip(0, 0.5), trip(0.0001, 0.0002), trip(0.4, 0.5)];
		const r = tripEnds(W, B);
				expect(r.nodes).toHaveLength(2);
		expect(r.edges).toEqual([{ a: 0, b: 1, n: 2 }]);
		expect(r.nodes[0].elsewhere).toBe(1);
		expect(r.nodes[1].elsewhere).toBe(0);
		expect(r.nodes[0].loops).toBe(1);
		expect(r.neither).toBe(1);
		// Relative layout: B lies 0.05 deg (about 5.6 km) north of A, centred on the pair.
		expect(r.nodes[0].x).toBe(0);
		expect(r.nodes[1].y - r.nodes[0].y).toBeCloseTo(5566, -1);
		expect(r.nodes[0].y + r.nodes[1].y).toBe(0);
	});
});

describe('trips vs usual', () => {
	it('bins by km with lower bounds inclusive', () => {
		expect([0.99, 1, 2.99, 3, 9.99, 10, 29.9, 30, 99, 100, 500].map(lengthBin)).toEqual([
			0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5
		]);
	});
	it('gives counts, per-week baseline and medians', () => {
		const t = (km: number): RoutineTrip => ({
			startedAt: 0,
			distanceM: km * 1000,
			startLon: 0,
			startLat: 0,
			endLon: 0,
			endLat: 0
		});
		const B = Array.from({ length: 16 }, () => t(2));
		const W = [t(0.5), t(5), t(50)];
		const r = tripsVsUsual(W, B);
		expect(r.countW).toBe(3);
		expect(r.usualPerWeek).toBe(2);
		expect(r.medianKmW).toBe(5);
		expect(r.medianKmB).toBe(2);
		expect(r.binsW).toEqual([1, 0, 1, 0, 1, 0]);
		expect(r.binsB).toEqual([0, 2, 0, 0, 0, 0]);
		expect(tripsVsUsual([], []).medianKmW).toBeNull();
	});
});

describe('trip scatter points', () => {
	it('gives [local hour, km, day] for W and [local hour, km] for B', () => {
		const t = (startedAt: number, km: number): RoutineTrip => ({
			startedAt,
			distanceM: km * 1000,
			startLon: 0,
			startLat: 0,
			endLon: 0,
			endLat: 0
		});
		const at = Date.UTC(2026, 0, 6, 21, 40);
		const clock = (x: number) => (new Date(x).getUTCHours() + 2 + new Date(x).getUTCMinutes() / 60) % 24;
		const r = tripsVsUsual([t(at, 80.34)], [t(at - DAY_MS, 0.02)], false, clock, () => 'D');
		expect(r.pointsW).toEqual([[23.67, 80.3, 'D']]);
		expect(r.pointsB).toEqual([[23.67, 0.1]]);
		expect(tripsVsUsual([], [t(at, 1)], true).pointsB).toBeNull();
	});
});

describe('thin baseline (one rule for all cards)', () => {
	const trip = (startedAt: number, km: number): RoutineTrip => ({
		startedAt,
		distanceM: km * 1000,
		startLon: 8,
		startLat: 47,
		endLon: 8.1,
		endLat: 47.1
	});
	const w0 = NOW - 7 * DAY_MS;
	const trips = [trip(NOW - DAY_MS, 2), trip(NOW - 2 * DAY_MS, 5), trip(w0 - DAY_MS, 3)];
	const utc = (t: number) => new Date(t).getUTCHours();

	it('baselineThin is the 80 h rule', () => {
		expect(baselineThin(79)).toBe(true);
		expect(baselineThin(80)).toBe(false);
	});
	it('tripsVsUsual(thin) keeps this week and drops every usual figure', () => {
		const r = tripsVsUsual(trips.slice(0, 2), trips.slice(2), true);
		expect(r.countW).toBe(2);
		expect(r.medianKmW).toBe(3.5);
		expect(r.binsW.reduce((a, b) => a + b, 0)).toBe(2);
		expect(r.usualPerWeek).toBeNull();
		expect(r.medianKmB).toBeNull();
		expect(r.binsB).toBeNull();
	});
	it('computeRoutine with a thin B hides trip comparison and trip ends, as routine and places do', () => {
		const rows = hours(NOW - 14 * DAY_MS, 40, () => ['a']);
		const r = computeRoutine(rows, trips, [w0, NOW], [NOW - 63 * DAY_MS, w0], utc);
		expect(r.thin).toBe(true);
		expect(r.routine.score).toBeNull();
		expect(r.places).toBeNull();
		expect(r.ends).toBeNull();
		expect(r.trips.usualPerWeek).toBeNull();
		expect(r.trips.binsB).toBeNull();
		expect(r.trips.countW).toBe(2);
	});
	it('computeRoutine with a full B keeps every comparison', () => {
		const rows = hours(NOW - 63 * DAY_MS, 56 * 24, () => ['a']);
		const r = computeRoutine(rows, trips, [w0, NOW], [NOW - 63 * DAY_MS, w0], utc);
		expect(r.thin).toBe(false);
		expect(r.ends).not.toBeNull();
		expect(r.trips.usualPerWeek).toBeCloseTo(1 / 8);
		expect(r.trips.binsB).not.toBeNull();
	});
	it('follows the chosen window: a 14-day W counts both weeks of trips and scales the blocks', () => {
		const w0 = NOW - 14 * DAY_MS;
		const b0 = w0 - 56 * DAY_MS;
		const rows = hours(b0, 70 * 24, () => ['a']);
		// One trip yesterday and one ten days back: inside W only for a 14-day window.
		const ts = [trip(NOW - DAY_MS, 2), trip(NOW - 10 * DAY_MS, 5)];
		const r = computeRoutine(rows, ts, [w0, NOW], [b0, w0], utc);
		expect(r.thin).toBe(false);
		expect(r.trips.countW).toBe(2);
		expect(r.blocks.map((b) => b.possible)).toEqual([84, 84, 84, 84]);
	});
});
