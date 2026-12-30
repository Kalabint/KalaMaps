import { describe, it, expect } from 'vitest';
import {
	aheadAnchors,
	aheadProfile,
	aheadWindows,
	anchorsFrom,
	askAgain,
	captureGroove,
	captureLimit,
	circDiff,
	clockAt,
	findGrooves,
	grooveFor,
	grooveProfile,
	kde,
	KDE_MIN_H_S,
	passRows as linePasses,
	passTimes,
	quantile,
	quartiles,
	secOfHour,
	thinAnchors,
	traversals,
	ANCHOR_M,
	HEADING_SPAN,
	MAX_AHEAD_MEMBERS,
	MATCH_M,
	MAX_SEG_S,
	MIN_GROOVE_N,
	MIN_SEEN,
	spanLimitS,
	STEP_MIN_S,
	type Anchor,
	type Fix,
	type PassRow,
	type RecordFix,
	type Traversal
} from '$lib/utils/liveGroove';
import { spansOf, unread } from '$lib/server/storage/groove';

/** Metres per degree of latitude; longitude at 47° scaled by cos. */
const LAT0 = 47;
const M_LAT = 111_195;
const M_LON = M_LAT * Math.cos((LAT0 * Math.PI) / 180);

/** A drive due east at `ms` m/s, 1 Hz, `n` fixes, starting at epoch ms `t0`. */
function eastDrive(t0: number, n: number, ms = 10): Fix[] {
	return Array.from({ length: n }, (_, i) => ({
		t: t0 + i * 1000,
		lon: 7 + (i * ms) / M_LON,
		lat: LAT0
	}));
}

/** Epoch ms at hh:mm:ss UTC on a day `d` days after 2026-01-05. */
const at = (h: number, m: number, s = 0, d = 0) => Date.UTC(2026, 0, 5 + d, h, m, s);

/** Anchors 0..n-1, `stepS` apart, starting at `t0`. */
function anchorsAt(t0: number, n: number, stepS = 20): Anchor[] {
	return Array.from({ length: n }, (_, i) => ({
		m: i * ANCHOR_M,
		t: t0 + i * stepS * 1000,
		lon: 7 + (i * ANCHOR_M) / M_LON,
		lat: LAT0,
		h: 90
	}));
}

/** Pass rows of one past traversal: anchor i passed at start + el[i] s (null: missed). */
function passRows(start: number, el: (number | null)[]): PassRow[] {
	return el.flatMap((e, i) => (e === null ? [] : [{ i, t: start + e * 1000, d: 5 }]));
}

describe('anchorsFrom', () => {
	it('places an anchor every ANCHOR_M with the heading of travel', () => {
		const a = anchorsFrom(eastDrive(at(6, 0), 101));
		// 1000 m of fixes 10 m apart, the first 20 m inside the departure disc; the
		// last anchors need HEADING_SPAN fixes after them. An anchor is the first
		// fix at or past its mark.
		expect(a).toHaveLength(5);
		a.forEach((x, k) => {
			expect(x.m).toBeGreaterThan(k * ANCHOR_M - 1e-6);
			expect(x.m).toBeLessThan(k * ANCHOR_M + 10 + 1e-6);
			expect(x.h).toBeCloseTo(90, 0);
		});
	});

	it('drops standing scatter before the departure', () => {
		const scatter: Fix[] = Array.from({ length: 30 }, (_, i) => ({
			t: at(6, 0) + i * 1000,
			lon: 7 + ((i % 2 ? 8 : -8) / M_LON),
			lat: LAT0 + (i % 3 ? 6 : -6) / M_LAT
		}));
		const drive = eastDrive(at(6, 0, 30), 60);
		const a = anchorsFrom([...scatter, ...drive]);
		// Anchor 0 is the last fix still within MATCH_M of the first, not the first fix.
		expect(a[0].t).toBeGreaterThanOrEqual(at(6, 0, 29));
		expect(a[0].h).toBeCloseTo(90, -1);
		expect(a[1].m).toBeGreaterThanOrEqual(ANCHOR_M);
	});

	it('emits nothing until HEADING_SPAN fixes follow', () => {
		// 30 m apart: no fix inside the departure disc.
		expect(anchorsFrom(eastDrive(at(6, 0), HEADING_SPAN, 30))).toEqual([]);
		expect(anchorsFrom(eastDrive(at(6, 0), HEADING_SPAN + 1, 30))).toHaveLength(1);
	});
});

/** A record fix `m` metres east of anchor 0, `s` seconds after `t0`. */
const rec = (t0: number, s: number, m: number, kmh = 36): RecordFix => ({
	t: t0 + s * 1000,
	lon: 7 + m / M_LON,
	lat: LAT0,
	kmh
});

describe('passRows', () => {
	const t0 = at(6, 0);
	const [, anchor] = anchorsAt(t0, 2);

	it('finds a line passing an anchor that neither fix is near, at the time along it', () => {
		const fixes = [rec(t0, 0, ANCHOR_M - 100), rec(t0, 16, ANCHOR_M + 60)];
		expect(100).toBeGreaterThan(MATCH_M);
		expect(60).toBeGreaterThan(MATCH_M);
		const rows = linePasses([anchor], fixes);
		expect(rows).toHaveLength(1);
		expect(rows[0].i).toBe(0);
		expect(rows[0].t).toBeCloseTo(t0 + 10_000, -2);
		expect(rows[0].d).toBeLessThan(1);
	});

	it('draws no line over more than MAX_SEG_S', () => {
		const fixes = [rec(t0, 0, ANCHOR_M - 200), rec(t0, MAX_SEG_S + 1, ANCHOR_M + 200)];
		expect(linePasses([anchor], fixes)).toEqual([]);
	});

	it('takes the direction of the line, and only a moving one', () => {
		const back = [rec(t0, 0, ANCHOR_M + 60), rec(t0, 16, ANCHOR_M - 100)];
		expect(linePasses([anchor], back)).toEqual([]);
		const creeping = [rec(t0, 0, ANCHOR_M - 10), rec(t0, 20, ANCHOR_M + 10)];
		expect(linePasses([anchor], creeping)).toEqual([]);
	});
});

describe('record gaps', () => {
	const anchors = anchorsAt(at(6, 36), 6);
	const start = at(6, 36, 0, -7);
	// Anchors 2 and 3 missed: 4 of 6 hit, under MIN_COVER of all six.
	const passes = passTimes(passRows(start, [0, 20, null, null, 80, 100]), 6);
	const whole = Array.from({ length: 101 }, (_, s) => rec(start, s, s * 10));

	it('does not count anchors missed while the record had nothing', () => {
		const holed = whole.filter((f) => f.t <= start + 30_000 || f.t >= start + 70_000);
		expect(traversals(anchors, passes, holed)).toEqual([
			{ start, el: [0, 20, null, null, 80, 100] }
		]);
	});

	it('counts an anchor passed over while the record was not read', () => {
		const split = whole
			.filter((f) => f.t <= start + 30_000 || f.t >= start + 70_000)
			.map((f) => ({ ...f, w: f.t <= start + 30_000 ? 1 : 2 }));
		expect(traversals(anchors, passes, split)).toEqual([]);
	});

	it('counts an anchor the record was there for', () => {
		expect(traversals(anchors, passes, whole)).toEqual([]);
	});
});

describe('departure timing', () => {
	const anchors = anchorsAt(at(6, 36), 6);
	const start = at(6, 36, 0, -7);
	const passes = passTimes(passRows(start, [0, 100, 120, 140, 160, 180]), 6);
	// Seen moving at anchor 0, then standing until 60 s, moving from 61 s.
	const record = [
		rec(start, 0, 0),
		...Array.from({ length: 60 }, (_, i) => rec(start, i + 1, 5, 0)),
		rec(start, 61, 15),
		rec(start, 62, 25)
	];

	it('times a trip that stood from when it set off, when today departed', () => {
		expect(traversals(anchors, passes, record, true)).toEqual([
			{ start: start + 61_000, el: [0, 39, 59, 79, 99, 119] }
		]);
	});

	it('leaves it at the anchor-0 pass when today started mid-route', () => {
		expect(traversals(anchors, passes, record, false)).toEqual([
			{ start, el: [0, 100, 120, 140, 160, 180] }
		]);
	});
});

describe('departure timing with anchors missed', () => {
	const anchors = anchorsAt(at(6, 36), 6);
	const start = at(6, 36, 0, -7);
	// Anchors 1 to 3 missed: the next one hit is 800 m on.
	const passes = passTimes(passRows(start, [0, null, null, null, 80, 100]), 6);
	/** 1 Hz over 100 s along the path, standing from `from` to `to` s at `m` metres. */
	const record = (m: number, from: number, to: number) =>
		Array.from({ length: 101 }, (_, s) =>
			s >= from && s <= to ? rec(start, s, m, 0) : rec(start, s, s * 10)
		).filter((f) => f.t <= start + 5_000 || f.t >= start + 45_000);
	const starts = (r: RecordFix[]) =>
		traversals(anchors, passes, r, true).map((t) => t.start - start);

	it('keeps the anchor-0 pass when the trip stood further on', () => {
		expect(starts(record(600, 60, 75))).toEqual([0]);
	});

	it('retimes a stand at the start however far the next hit is', () => {
		const stand = Array.from({ length: 101 }, (_, s) =>
			s >= 1 && s <= 3 ? rec(start, s, 5, 0) : rec(start, s, s * 10)
		).filter((f) => f.t <= start + 5_000 || f.t >= start + 45_000);
		expect(starts(stand)).toEqual([4_000]);
	});
});

describe('the floor on anchors seen', () => {
	const anchors = anchorsAt(at(6, 36), 6);
	const start = at(6, 36, 0, -7);
	// Nothing recorded between the ends: every missed anchor is excused.
	const holed = [rec(start, 0, 0), rec(start, 100, 5 * ANCHOR_M)];
	const tr = (el: (number | null)[]) =>
		traversals(anchors, passTimes(passRows(start, el), 6), holed);

	it('drops a trip that passed under MIN_SEEN of the anchors, gaps or not', () => {
		expect(tr([0, null, null, null, null, 100])).toEqual([]);
		expect(MIN_SEEN * 6).toBe(3);
		expect(tr([0, 20, null, null, null, 100])).toHaveLength(1);
	});
});

describe('passTimes', () => {
	it('splits passes at PASS_SPLIT_S and times each at its closest fix', () => {
		const rows: PassRow[] = [
			{ i: 0, t: 1000_000, d: 20 },
			{ i: 0, t: 1003_000, d: 2 },
			{ i: 0, t: 1006_000, d: 18 },
			{ i: 0, t: 1400_000, d: 9 },
			{ i: 1, t: 1020_000, d: 4 }
		];
		expect(passTimes(rows, 2)).toEqual([[1003_000, 1400_000], [1020_000]]);
	});
});

describe('traversals', () => {
	const anchors = anchorsAt(at(6, 36), 6);

	it('chains passes in order and records elapsed seconds', () => {
		const start = at(6, 36, 0, -7);
		const rows = passRows(start, [0, 22, 41, 60, 83, 100]);
		const tr = traversals(anchors, passTimes(rows, 6));
		expect(tr).toEqual([{ start, el: [0, 22, 41, 60, 83, 100] }]);
	});

	it('lets a missed anchor widen the next step instead of breaking the chain', () => {
		// Today's steps are 20 s, so each reach is max(3 × today's s since the last
		// anchor reached, STEP_MIN_S). Anchor 2 is missed; anchor 3 then has
		// max(3 × 40, 120) = 120 s from anchor 1. At 130 s it misses too, and four
		// of six anchors are under MIN_COVER.
		const start = at(6, 36, 0, -7);
		const broken = passRows(start, [0, 20, null, 150, 170, 190]);
		expect(traversals(anchors, passTimes(broken, 6))).toEqual([]);
		// At 110 s it is reached, and five of six anchors are enough.
		const ok = passRows(start, [0, 20, null, 130, 150, 170]);
		expect(traversals(anchors, passTimes(ok, 6))[0].el).toEqual([0, 20, null, 130, 150, 170]);
	});

	it('needs MIN_COVER of the anchors and the last one', () => {
		const start = at(6, 36, 0, -7);
		const noLast = passRows(start, [0, 20, 40, 60, 80, null]);
		expect(traversals(anchors, passTimes(noLast, 6))).toEqual([]);
		const thin = passRows(start, [0, null, null, 60, 80, 100]);
		expect(traversals(anchors, passTimes(thin, 6))).toEqual([]);
	});

	it('does not take a pass from before the previous anchor', () => {
		// The opposite direction would hit the anchors in reverse order.
		const start = at(6, 36, 0, -7);
		const rows = passRows(start, [0, -20, -40, -60, -80, -100]);
		expect(traversals(anchors, passTimes(rows, 6))).toEqual([]);
	});
});

describe('the hour circle', () => {
	it('folds epoch ms into seconds of the hour and wraps differences', () => {
		expect(secOfHour(at(6, 36, 30))).toBe(36 * 60 + 30);
		expect(circDiff(59 * 60, 1 * 60)).toBe(-120);
		expect(circDiff(1 * 60, 59 * 60)).toBe(120);
	});

	it('keeps the clock of today unfolded past half an hour from the groove', () => {
		// Started 12:43:20 against a :42:34 groove (+46 s); half an hour on it is
		// +1846 s, where folding the time of day alone would read -1754.
		const first = at(12, 43, 20);
		expect(clockAt(first, first, 42 * 60 + 34)).toBe(46);
		expect(clockAt(at(13, 13, 20), first, 42 * 60 + 34)).toBe(1846);
		expect(circDiff(secOfHour(at(13, 13, 20)), 42 * 60 + 34)).toBe(-1754);
	});

	it('quartiles match Python statistics.quantiles (exclusive)', () => {
		expect(quartiles([1, 2, 3, 4, 5, 6, 7, 8])).toEqual([2.25, 4.5, 6.75]);
		expect(quartiles([3, 1, 2])).toEqual([1, 2, 3]);
		// statistics.quantiles([1..10], n=10)[0] and [8]: 1.1 and 9.9.
		const ten = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
		expect(quantile(ten, 0.1)).toBeCloseTo(1.1, 9);
		expect(quantile(ten, 0.9)).toBeCloseTo(9.9, 9);
	});
});

describe('findGrooves', () => {
	it('finds a slot driven often and ignores clumps below MIN_GROOVE_N', () => {
		const starts = [
			...Array.from({ length: 20 }, (_, d) => at(6, 36, (d * 7) % 90, d)),
			at(15, 10, 0, 1),
			at(15, 11, 0, 2),
			at(12, 52, 0, 3)
		];
		const g = findGrooves(starts);
		expect(g).toHaveLength(1);
		expect(g[0].members).toHaveLength(20);
		expect(Math.abs(circDiff(g[0].centreS, 36 * 60 + 45))).toBeLessThan(30);
	});

	it('finds no groove in starts spread over the whole hour', () => {
		const starts = Array.from({ length: 240 }, (_, i) => at(8, 0, 0, i) + ((i * 15) % 3600) * 1000);
		expect(findGrooves(starts)).toEqual([]);
	});

	it('finds a second regular slot against the traversals left outside the first', () => {
		// A half-hourly train: 46 starts around :13:20, 28 around :42:23. The second
		// slot holds 28 of 74 (38 %), under GROOVE_CONTRAST times the even share of all
		// 74, but well over it against the 28 left once the first groove is out.
		const starts = [
			...Array.from({ length: 46 }, (_, d) => at(8, 13, 20 + ((d * 37) % 121) - 60, d)),
			...Array.from({ length: 28 }, (_, d) => at(9, 42, 23 + ((d * 53) % 121) - 60, 50 + d))
		];
		const g = findGrooves(starts);
		expect(g).toHaveLength(2);
		expect(g[0].members).toHaveLength(46);
		expect(g[1].members).toHaveLength(28);
		expect(Math.abs(g[0].centreS - (13 * 60 + 20))).toBeLessThan(30);
		expect(Math.abs(g[1].centreS - (42 * 60 + 23))).toBeLessThan(30);
	});

	it('centres a groove across the top of the hour', () => {
		const starts = Array.from({ length: 10 }, (_, d) => at(7, d % 2 ? 59 : 1, 0, d));
		const g = findGrooves(starts);
		expect(g).toHaveLength(1);
		expect(Math.abs(circDiff(g[0].centreS, 0))).toBeLessThanOrEqual(60);
	});
});

describe('captureGroove', () => {
	const groove = (min: number, n = 10) => ({
		centreS: min * 60,
		members: Array.from({ length: n }, (_, i) => i)
	});

	it('captures within half the gap to the neighbour, at most CAPTURE_MAX_S', () => {
		const gs = [groove(5), groove(35)];
		expect(captureLimit(gs, gs[0])).toBe(600);
		const close = [groove(0), groove(12)];
		expect(captureLimit(close, close[0])).toBe(360);
		expect(captureGroove(close, at(6, 5, 0))?.groove.centreS).toBe(0);
		expect(captureGroove(close, at(6, 7, 0))?.groove.centreS).toBe(720);
		expect(captureGroove(gs, at(6, 20, 0))).toBeNull();
	});

	it('reports the signed offset of the start from the groove', () => {
		const c = captureGroove([groove(58)], at(6, 1, 30));
		expect(c?.offsetS).toBe(210);
	});
});

describe('grooveFor', () => {
	/** n past traversals at :36:00 ± a few s, elapsed 20 s per anchor; today starts at `todayStart`. */
	function scene(todayStart: number, n = 8, todayStepS = 20) {
		const anchors = anchorsAt(todayStart, 6, todayStepS);
		const rows: PassRow[] = [];
		for (let d = 1; d <= n; d++) {
			const start = at(6, 36, (d % 3) - 1, -d);
			rows.push(...passRows(start, [0, 20, 40, 60, 80, 100]));
		}
		return { anchors, rows };
	}

	it('shows a late departure as late at every anchor', () => {
		// Two minutes late, then driven exactly as the groove: +120 s throughout. A
		// band centred on today's start would have moved with it and read 0.
		const { anchors, rows } = scene(at(6, 38));
		const r = grooveFor(anchors, rows);
		expect(r.groove?.n).toBe(8);
		expect(r.groove?.minute).toBeCloseTo(36, 1);
		expect(r.groove?.offsetS).toBe(120);
		expect(r.points).toHaveLength(6);
		for (const p of r.points) expect(p.delayS).toBe(120);
	});

	it('adds time lost on the way to the start offset', () => {
		const { anchors, rows } = scene(at(6, 36), 8, 25);
		const r = grooveFor(anchors, rows);
		expect(r.points.map((p) => p.delayS)).toEqual([0, 5, 10, 15, 20, 25]);
		expect(r.points[5].n).toBe(8);
	});

	it('says why there is no groove', () => {
		expect(grooveFor(anchorsAt(at(6, 36), 1), []).reason).toBe('short');
		const few = scene(at(6, 36), MIN_GROOVE_N - 1);
		expect(grooveFor(few.anchors, few.rows)).toMatchObject({
			reason: 'few-traversals',
			traversals: MIN_GROOVE_N - 1,
			groove: null
		});
		const late = scene(at(6, 50));
		expect(grooveFor(late.anchors, late.rows)).toMatchObject({
			reason: 'outside',
			grooves: [{ n: 8 }],
			groove: null,
			points: []
		});
	});

	it('profiles the groove clock with its IQR', () => {
		const { anchors, rows } = scene(at(6, 36));
		const r = grooveFor(anchors, rows);
		const tr = traversals(anchors, passTimes(rows, anchors.length));
		const g = findGrooves(tr.map((t) => t.start))[0];
		expect(grooveProfile(anchors, tr, g)).toEqual(r.points);
		// Members start at :35:59, :36:00, :36:01: the clock spread is theirs.
		expect(r.points[0].q3S - r.points[0].q1S).toBeLessThanOrEqual(2);
	});

	it('carries the river: p10–p90 around the IQR, the anchor time, one track per member', () => {
		const { anchors, rows } = scene(at(6, 38));
		const r = grooveFor(anchors, rows);
		for (const [k, p] of r.points.entries()) {
			expect(p.t).toBe(anchors[k].t);
			expect(p.p10S).toBeLessThanOrEqual(p.q1S);
			expect(p.q1S).toBeLessThanOrEqual(p.medS);
			expect(p.medS).toBeLessThanOrEqual(p.q3S);
			expect(p.q3S).toBeLessThanOrEqual(p.p90S);
		}
		expect(r.tracks).toHaveLength(8);
		for (const tr of r.tracks) expect(tr).toHaveLength(r.points.length);
		// Today's clock is the median plus its delay; a member's is its start offset plus elapsed.
		expect(r.points[2].medS + r.points[2].delayS).toBe(120 + 40);
		expect(r.tracks.map((tr) => tr[2]).sort((a, b) => a! - b!)[0]).toBe(39);
	});

	it('returns no tracks without a groove', () => {
		const late = scene(at(6, 50));
		expect(grooveFor(late.anchors, late.rows).tracks).toEqual([]);
	});
});

describe('spanLimitS', () => {
	it('sums the step limits of traversals over the anchors', () => {
		expect(spanLimitS(anchorsAt(0, 6, 20))).toBe(5 * STEP_MIN_S);
		expect(spanLimitS(anchorsAt(0, 3, 100))).toBe(600);
	});
});

describe('spansOf', () => {
	const s = (...v: number[]) => v.map((x) => x * 1000);
	const pad = MAX_SEG_S * 1000;

	it('reads from the latest visit of anchor 0 to each visit of the last', () => {
		expect(spansOf(s(100, 5000, 5010), s(5600, 5605), 720)).toEqual([
			[5000_000 - pad, 5605_000 + pad]
		]);
	});

	it('drops a visit of the last anchor with no start within the limit', () => {
		expect(spansOf(s(100), s(2000), 720)).toEqual([]);
		expect(spansOf(s(5000), s(2000), 720)).toEqual([]);
	});

	it('merges overlapping spans', () => {
		expect(spansOf(s(0), s(100, 710), 720)).toEqual([[-pad, 710_000 + pad]]);
	});
});

describe('aheadAnchors', () => {
	const from: Anchor = { m: 400, t: 40_000, lon: 7, lat: LAT0, h: 90 };
	const place = (km: number): [number, number] => [7 + (km * 1000) / M_LON, LAT0];
	const due = (km: number) => from.t + (km - 2) * 100_000;

	it('goes on every ANCHOR_M to the end of the way, with one at the end', () => {
		const a = aheadAnchors(from, 2, 2.7, place, due);
		expect(a.map((x) => +x.km.toFixed(3))).toEqual([2.2, 2.4, 2.6, 2.7]);
		expect(a.map((x) => Math.round(x.m))).toEqual([600, 800, 1000, 1100]);
		expect(a[0].h).toBeCloseTo(90, 0);
		expect(a[0].t).toBeCloseTo(from.t + 20_000, -1);
	});

	it('ends where the place or the time is not known, and never goes back in time', () => {
		expect(aheadAnchors(from, 2, 3, place, (km) => (km > 2.5 ? null : 0))).toHaveLength(2);
		expect(aheadAnchors(from, 2, 2.4, place, () => 0).map((x) => x.t)).toEqual([from.t, from.t]);
	});
});

describe('the groove ahead', () => {
	// Three anchors driven, four ahead, 200 m and 20 s apart; members at 10 m/s.
	const all = anchorsAt(at(12, 0), 7);
	const anchors = all.slice(0, 3);
	const ahead = all.slice(3);
	/** One member a day: a fix a second to `until` s, north of the way from `offM` metres on. */
	const member = (day: number, until = 140, offM = Infinity, skip: [number, number] = [0, 0]) => {
		const start = at(12, 0, 0, -day);
		const fixes = Array.from({ length: until + 1 }, (_, s) => s).map((s) => {
			const m = s * 10;
			const aside = m > offM || (m > skip[0] && m < skip[1]);
			return { ...rec(start, s, m), lat: LAT0 + (aside ? 100 / M_LAT : 0) };
		});
		return { trav: { start, el: [0, 20, 40] } as Traversal, fixes };
	};
	const profile = (ms: ReturnType<typeof member>[]) =>
		aheadProfile(
			anchors,
			ahead,
			ms.map((m) => m.trav),
			0,
			ms.flatMap((m) => m.fixes).sort((a, b) => a.t - b.t)
		);
	const five = [5, 4, 3, 2, 1].map((d) => member(d));
	const counts = (p: ReturnType<typeof profile>) => p.map((x) => x.vals.length);

	it("gives the members' clocks at the anchors ahead", () => {
		const p = profile(five);
		expect(p.map((x) => x.m)).toEqual(ahead.map((a) => a.m));
		expect(p.map((x) => x.medS)).toEqual([60, 80, 100, 120].map((v) => expect.closeTo(v, 0)));
		expect(counts(p)).toEqual([5, 5, 5, 5]);
	});

	it('loses a member that ended or turned off, from there on', () => {
		// Ends at 900 m; turns off at 700 m.
		const ended = member(6, 90);
		const turned = member(7, 140, 700);
		expect(counts(profile([turned, ended, ...five]))).toEqual([7, 6, 5, 5]);
	});

	it('counts a member again that is off the way for two anchors and back', () => {
		const p = profile([member(6, 140, Infinity, [750, 1050]), ...five]);
		expect(counts(p)).toEqual([6, 5, 5, 6]);
	});

	it('stops at the first anchor too few members reach', () => {
		expect(profile(five.map((m, k) => (k ? m : member(5, 90))))).toHaveLength(2);
	});

	it('reads for the newest members only, to three times the way ahead', () => {
		const trav = Array.from({ length: MAX_AHEAD_MEMBERS + 5 }, (_, i) => ({
			start: i * 1_000_000,
			el: [0, 20, 40]
		}));
		const w = aheadWindows(anchors, ahead, trav);
		const pad = MAX_SEG_S * 1000;
		expect(w).toHaveLength(MAX_AHEAD_MEMBERS);
		// 80 s due, three times that.
		expect(w[0]).toEqual([5_040_000 - pad, 5_040_000 + 240_000 + pad]);
	});
});

describe('askAgain', () => {
	it('asks for a new anchor, and for a way ahead that has grown', () => {
		expect(askAgain(5, 4, 3, 3)).toBe(true);
		expect(askAgain(5, 5, 3, 3)).toBe(false);
		// The first prediction, then one that reaches further.
		expect(askAgain(5, 5, 3, -Infinity)).toBe(true);
		expect(askAgain(5, 5, 4, 3)).toBe(true);
		expect(askAgain(5, 5, 3.1, 3)).toBe(false);
		expect(askAgain(5, 5, -Infinity, 3)).toBe(false);
	});
});

describe('unread', () => {
	const held = (w: number, ...t: number[]): RecordFix[] =>
		t.map((x) => ({ t: x, lon: 7, lat: LAT0, kmh: 0, w }));

	it('leaves out what the held stretches cover, and takes each moment once', () => {
		const record = [...held(1, 100, 150, 200), ...held(2, 500, 600)];
		expect(
			unread(
				[
					[550, 900],
					[180, 520],
					[50, 120]
				],
				record
			)
		).toEqual([
			[50, 99],
			[201, 499],
			[601, 900]
		]);
		expect(unread([[110, 190]], record)).toEqual([]);
	});
});

describe('thinAnchors', () => {
	it('keeps the ends and the count', () => {
		const a = anchorsAt(at(6, 0), 400);
		const t = thinAnchors(a, 150);
		expect(t).toHaveLength(150);
		expect(t[0]).toBe(a[0]);
		expect(t[149]).toBe(a[399]);
		expect(thinAnchors(a.slice(0, 10), 150)).toHaveLength(10);
	});
});

describe('kde', () => {
	const ys = Array.from({ length: 1201 }, (_, i) => -300 + i * 0.5);
	const area = (d: number[]) => d.reduce((a, v) => a + v * 0.5, 0);

	it('integrates to 1 and peaks at a tight cluster', () => {
		const d = kde([-2, -1, 0, 1, 2], ys);
		expect(area(d)).toBeCloseTo(1, 3);
		expect(ys[d.indexOf(Math.max(...d))]).toBeCloseTo(0, 0);
	});

	it('draws a loose groove lower and wider than a tight one', () => {
		const tight = kde([-10, -5, 0, 5, 10], ys);
		const loose = kde([-100, -50, 0, 50, 100], ys);
		expect(Math.max(...tight)).toBeGreaterThan(5 * Math.max(...loose));
		const width = (d: number[]) => d.filter((v) => v > Math.max(...d) / 2).length;
		expect(width(loose)).toBeGreaterThan(5 * width(tight));
	});

	it('never smooths narrower than KDE_MIN_H_S', () => {
		const d = kde([0, 0, 0, 0, 0], ys);
		// A Gaussian of sd h has its half maximum at ±1.177 h.
		const half = d.filter((v) => v > Math.max(...d) / 2).length * 0.5;
		expect(half).toBeGreaterThan(2 * 1.17 * KDE_MIN_H_S - 1);
		expect(kde([], [0, 1])).toEqual([0, 0]);
	});
});
