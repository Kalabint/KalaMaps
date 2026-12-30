import { describe, it, expect } from 'vitest';
import {
	accelHere,
	accelSeries,
	advanceLedger,
	cdfAt,
	cellsFrom,
	usualOver,
	emptyLedger,
	kmAtTime,
	driveState,
	standingAt,
	standingShown,
	displacementM,
	departureIn,
	ledgerTotals,
	meanKmh,
	movingPercentile,
	openPath,
	paceRatio,
	piecesAlong,
	projectAhead,
	segmentsBetween,
	speedHere,
	timeAtKm,
	valueAtCdf,
	projectionPoints,
	whenAt,
	type Outlook,
	type Piece,
	type TrailFix
} from '$lib/utils/liveDelta';
import { SPEED_EDGES } from '$lib/components/insights/flyby';
import type { SpeedPositionRow } from '$lib/components/insights/routeChart';

const ACCEL_EDGES = Array.from({ length: 33 }, (_, i) => (i - 16) / 2);

/** A speed CDF at SPEED_EDGES from point masses { kmh: share }. */
function speedCdf(masses: Record<number, number>): number[] {
	return SPEED_EDGES.map((e) =>
		Object.entries(masses).reduce((s, [v, w]) => s + (Number(v) < e ? w : 0), 0)
	);
}
/** An acceleration CDF at ACCEL_EDGES, uniform on [lo, hi]. */
function accelCdf(lo: number, hi: number): number[] {
	return ACCEL_EDGES.map((e) => Math.min(1, Math.max(0, (e - lo) / (hi - lo))));
}

/** n cells of `cellKm`, each with the same distributions. */
function corridor(
	n: number,
	cdf: number[],
	opts: { cellKm?: number; acdf?: number[]; t?: number } = {}
): SpeedPositionRow[] {
	const cellKm = opts.cellKm ?? 0.02;
	return Array.from({ length: n }, (_, i) => ({
		pos: i,
		cum_km: i * cellKm,
		n: 50,
		t: opts.t ?? 10,
		cdf,
		acdf: opts.acdf
	}));
}

/** Degrees of longitude per km due east at lat 47.19. */
const LON_PER_KM = 1 / (111.32 * Math.cos((47.19 * Math.PI) / 180));
/** A fix at `km` due east of 7.4, 47.19, with the corridor km equal to the ground km. */
const at = (km: number, kmh: number, t: number): TrailFix => ({
	km,
	kmh,
	t,
	lon: 7.4 + km * LON_PER_KM,
	lat: 47.19
});

/** Fixes at a constant speed from km 0, one per second. */
function drive(kmh: number, seconds: number, t0 = 0, km0 = 0): TrailFix[] {
	return Array.from({ length: seconds + 1 }, (_, i) => at(km0 + (kmh / 3600) * i, kmh, t0 + i * 1000));
}

/**
 * A phone standing at `km` for `seconds`, one fix per `stepS`: up to 20 m of
 * scatter around the spot, reported speeds up to 13 km/h, and corridor km that
 * snaps anywhere within 80 m, as a standing phone's fixes did.
 */
function standing(km: number, seconds: number, t0: number, stepS = 3): TrailFix[] {
	return Array.from({ length: Math.floor(seconds / stepS) + 1 }, (_, i) => {
		const r = Math.sin(i * 12.9898) * 43758.5453;
		const u = r - Math.floor(r);
		const f = at(km, 13 * u, t0 + i * stepS * 1000);
		return { ...f, km: km + 0.08 * u, lon: f.lon + (0.02 * (u - 0.5) * 2) * LON_PER_KM, lat: 47.19 + 0.00018 * (u - 0.5) };
	});
}

describe('CDF helpers', () => {
	it('reads a CDF between edges and inverts it', () => {
		const cdf = speedCdf({ 49: 0.5, 51: 0.5 });
		expect(cdfAt(cdf, SPEED_EDGES, 50)).toBeCloseTo(0.5);
		expect(valueAtCdf(cdf, SPEED_EDGES, 0.5)).toBeCloseTo(50, 0);
		expect(valueAtCdf(accelCdf(-1, 1), ACCEL_EDGES, 0.5)).toBeCloseTo(0);
	});

	it('mean is the time-weighted mean of the bucket midpoints', () => {
		// 60 % of the time in the 0-2 km/h bucket (midpoint 1), 40 % in 48-50 (midpoint 49).
		const cdf = speedCdf({ 0.5: 0.6, 49: 0.4 });
		expect(meanKmh(cdf, SPEED_EDGES)).toBeCloseTo(0.6 * 1 + 0.4 * 49, 5);
	});

	it('moving percentile ignores the stopped mass', () => {
		const cdf = speedCdf({ 0.5: 0.6, 39: 0.2, 59: 0.2 });
		expect(movingPercentile(cdf, SPEED_EDGES, 50)).toBeCloseTo(0.5, 2);
		expect(movingPercentile(speedCdf({ 0.5: 1 }), SPEED_EDGES, 50)).toBeNull();
	});
});

describe('usual time', () => {
	it('a red-light cell is priced at its mean, waits included, not at a near-zero median', () => {
		// Two passes of a 20 m cell: one waits 20 s and crosses in 2 s at 36 km/h,
		// one crosses in 2 s. 24 s in the cell, 4 of them at 36: sum_speed = 144,
		// a mean of 6 km/h (above the pricing floor).
		const cdf = speedCdf({ 0: 20 / 24, 37: 4 / 24 });
		const [cell] = cellsFrom(
			corridor(1, cdf, { t: 24 }).map((r) => ({ ...r, sum_speed: 4 * 36 })),
			SPEED_EDGES
		);
		// The average traversal, (22 + 2) / 2 = 12 s; the median speed is 0.
		expect(0.02 * cell.paceS).toBeCloseTo(12, 5);
		expect(cell.stopShare).toBeCloseTo(20 / 24, 2);
		// Without the sum, the CDF's bucket midpoints price the 20 s wait at 1 km/h.
		const [fromCdf] = cellsFrom(corridor(1, cdf, { t: 24 }), SPEED_EDGES);
		expect(0.02 * fromCdf.paceS).toBeLessThan(12);
	});

	it('floors a cell mean at 5 km/h: standing history prices at 720 s/km', () => {
		const stood = (sum: number, t: number) =>
			cellsFrom(
				corridor(2, speedCdf({ 0: 1 }), { t }).map((r) => ({ ...r, sum_speed: sum })),
				SPEED_EDGES
			);
		// 31 891 s at a mean of 0.04 km/h, and a mean of exactly 0.
		expect(stood(0.04 * 31891, 31891)[0].paceS).toBeCloseTo(720, 9);
		expect(stood(0, 10)[0].paceS).toBeCloseTo(720, 9);
		const [normal] = cellsFrom(
			corridor(1, speedCdf({ 44: 1 }), { t: 10 }).map((r) => ({ ...r, sum_speed: 440 })),
			SPEED_EDGES
		);
		expect(normal.paceS).toBeCloseTo(3600 / 44, 9);
		// No history: unpriced.
		const [none] = cellsFrom(corridor(1, speedCdf({}), { t: 0 }), SPEED_EDGES);
		expect(none.paceS).toBe(Infinity);
		const cells = stood(0.04 * 31891, 31891);
		expect(usualOver(cells, 0, 0.023).s).toBeCloseTo(16.56, 9);
	});

	it('cells end where the next unrolled cell starts, gaps split evenly', () => {
		const rows = corridor(3, speedCdf({ 49: 1 }));
		rows[2] = { ...rows[2], pos: 4, cum_km: 0.1 }; // pos 2, 3 unpriced
		const cells = cellsFrom(rows, SPEED_EDGES);
		expect(cells[1].km1).toBeCloseTo(0.02 + (0.1 - 0.02) / 3);
	});
});

describe('trail time and km', () => {
	const trail: TrailFix[] = [
		at(0, 36, 0),
		at(0.01, 36, 1000),
		at(0.01, 0, 31000), // waits 30 s
		at(0.02, 36, 32000)
	];
	it('first reaching a km interpolates; a wait lands in the piece after it', () => {
		expect(timeAtKm(trail, 0.005)).toBeCloseTo(500);
		expect(timeAtKm(trail, 0.015)).toBeCloseTo(31500);
		expect(timeAtKm(trail, 0.03)).toBeNull();
	});
	it('km at a time holds still through the wait', () => {
		expect(kmAtTime(trail, 16000)).toBeCloseTo(0.01);
		expect(kmAtTime(trail, 31500)).toBeCloseTo(0.015);
	});
});

describe('delta ledger', () => {
	const cdf = speedCdf({ 49: 1 }); // usual 49 km/h everywhere
	const cells = cellsFrom(corridor(100, cdf), SPEED_EDGES); // 2 km

	it('a drive at the usual speed is on pace; slower loses exactly its extra time', () => {
		const on = ledgerTotals(advanceLedger(emptyLedger(), cells, drive(49, 120)));
		expect(Math.abs(on.deltaS)).toBeLessThan(0.5);
		// 1 km at 40 instead of 49: 90 s against 73.47 s.
		const slow = ledgerTotals(advanceLedger(emptyLedger(), cells, drive(40, 90)));
		expect(slow.pricedKm).toBeCloseTo(1, 5);
		expect(slow.deltaS).toBeCloseTo(90 - 3600 / 49, 0);
	});

	it('unpriced pieces advance the ledger but add no delta', () => {
		const holed = cellsFrom(
			corridor(100, cdf).filter((r) => r.cum_km < 0.3 || r.cum_km >= 0.6),
			SPEED_EDGES
		);
		// The cell before the hole stretches across it (split over the missing cells),
		// so take the hole out of the paces too: the piece only counts covered length.
		const led = advanceLedger(emptyLedger(), holed, drive(40, 90));
		const t = ledgerTotals(led);
		expect(t.km).toBeCloseTo(1, 5);
		expect(led.pieces.length).toBe(10);
	});

	it('banks only new pieces as the trail grows, keyed by time', () => {
		const tr = drive(49, 150);
		let led = advanceLedger(emptyLedger(), cells, tr.slice(0, 61));
		const first = led.pieces.length;
		led = advanceLedger(led, cells, tr);
		expect(first).toBe(8); // 61 s at 49 km/h = 0.83 km
		expect(led.pieces.length).toBe(20);
		for (let i = 1; i < led.pieces.length; i++)
			expect(led.pieces[i].t0).toBeCloseTo(led.pieces[i - 1].t1, 6);
	});

	it('the open path runs from the last piece to the newest fix', () => {
		const tr = drive(49, 120); // 1.63 km: the priced 0.5 km leaves the rest open
		const led = advanceLedger(emptyLedger(), cells, tr, undefined, 0.5);
		const path = openPath(led, tr);
		expect(path[0]).toEqual(led.pieces[4].path.at(-1));
		expect(path.at(-1)).toEqual([tr.at(-1)!.lon, tr.at(-1)!.lat]);
		expect(openPath(emptyLedger(), tr)).toEqual([]);
		// Trimmed past the ledger's end: no chord from the last piece to the trail.
		const trimmed = tr.slice(80);
		expect(openPath(led, trimmed)[0]).toEqual([trimmed[0].lon, trimmed[0].lat]);
	});

	it('pieces past the priced end wait for the next rebuild instead of banking unpriced', () => {
		const tr = drive(49, 120); // 1.63 km driven
		const cut = advanceLedger(emptyLedger(), cells, tr, undefined, 0.5);
		expect(cut.pieces.length).toBe(5);
		expect(cut.pieces.every((p) => p.usualS !== null)).toBe(true);
		// The rebuild lands with the corridor priced further: the rest banks, priced.
		const more = advanceLedger(cut, cells, tr, undefined, 2);
		expect(more.pieces.length).toBe(16);
		expect(more.pieces[5].t0).toBeCloseTo(cut.pieces[4].t1, 6);
	});

	it('a rebuilt trail that ends before the banked pieces banks nothing until it catches up', () => {
		const tr = drive(49, 120);
		const led = advanceLedger(emptyLedger(), cells, tr);
		// The rebuild started 20 s ago: its trail has the first 100 fixes only.
		const again = advanceLedger(led, cells, tr.slice(0, 101));
		expect(again).toBe(led);
		const later = advanceLedger(again, cells, drive(49, 140));
		expect(ledgerTotals(later).km).toBeCloseTo(Math.floor((49 * 140) / 360) / 10, 5);
	});

	it('pieces never add up to more than the time elapsed, whatever km the trail reports', () => {
		// km jumps 0.5 km ahead at 10 s (a fix read on another pass of the same road),
		// then the trail carries on from there.
		const tr = drive(49, 120).map((f, i) => (i >= 10 ? { ...f, km: f.km + 0.5 } : f));
		const led = advanceLedger(emptyLedger(), cells, tr);
		const tot = ledgerTotals(led);
		expect(tot.mineS).toBeLessThanOrEqual((tr[tr.length - 1].t - tr[0].t) / 1000);
		for (let i = 1; i < led.pieces.length; i++)
			expect(led.pieces[i].t0).toBeGreaterThanOrEqual(led.pieces[i - 1].t1);
	});

	it('a standing phone is not on a drive: nothing is banked however long it stands', () => {
		// 11 min standing, as seen on a phone that read "638 s lost · 0.0 km".
		const tr = standing(0.5, 660, 0);
		expect(standingAt(tr, tr.length - 1)).toBe(true);
		const d = driveState(tr);
		expect(d.moving).toBe(false);
		expect(d.arriveT).toBe(0);
		const led = advanceLedger(emptyLedger(), cells, tr);
		expect(led.pieces).toHaveLength(0);
		expect(led.startT).toBeNull();
	});

	const shown = (tr: TrailFix[]) => standingShown(tr, driveState(tr));

	it('standing is said only when the trail shows it', () => {
		// Just followed while driving: under 200 m, not moving by driveState, nothing to say.
		const short = drive(37, 15); // 154 m
		expect(driveState(short).moving).toBe(false);
		expect(shown(short)).toBe(false);
		expect(displacementM(short)).toBeCloseTo(154, 0);
		// Past 200 m it is a drive.
		expect(driveState(drive(37, 30)).moving).toBe(true);
		expect(shown(drive(37, 30))).toBe(false);
		// Parked: said once the trail covers STOP_S.
		expect(shown(standing(0.5, 120, 0))).toBe(false);
		expect(shown(standing(0.5, 660, 0))).toBe(true);
		// A drive that ended shows it, however short the stop's share of the trail.
		const arrive = drive(49, 90);
		const end = arrive[arrive.length - 1];
		const ended = [...arrive, ...standing(end.km, 600, end.t + 1000)];
		expect(shown(ended)).toBe(true);
		expect(shown([])).toBe(false);
	});

	it('under STOP_S of trail, it is a drive only once it has gone MIN_TRIP_EXTENT_M', () => {
		expect(driveState(standing(0.5, 120, 0)).moving).toBe(false);
		expect(driveState(drive(49, 20)).moving).toBe(true); // 272 m
	});

	it('a drive that ends in a long jittery stop: frozen at arrival, a new drive on moving off', () => {
		const arrive = drive(49, 90); // 1.225 km
		const end = arrive[arrive.length - 1];
		const stop = standing(end.km, 600, end.t + 1000);
		const tr = [...arrive, ...stop];
		const d = driveState(tr);
		expect(d.moving).toBe(false);
		// Arrived once within 200 m: 200 m at 49 km/h is 14.7 s before the end of the approach.
		expect(d.arriveT).toBeGreaterThanOrEqual(end.t - 16000);
		expect(d.arriveT).toBeLessThanOrEqual(end.t - 13000);

		// Banked while the approach was a drive, then nothing more while it stands.
		let led = advanceLedger(emptyLedger(), cells, arrive);
		const banked = led.pieces.length;
		for (let n = 10; n <= stop.length; n += 10) led = advanceLedger(led, cells, [...arrive, ...stop.slice(0, n)]);
		// Until STOP_S has passed it may still count as the drive: the stop's own
		// minutes are then cut off at the arrival.
		const fin = ledgerTotals(led, null, d.arriveT!);
		expect(Math.abs(fin.deltaS)).toBeLessThan(0.5);
		expect(fin.km).toBeCloseTo(Math.floor((1.225 - 0.2) * 10) / 10, 1);
		expect(led.pieces.length).toBeGreaterThanOrEqual(banked);

		// Moves off: a new ledger from the last fix it still stood at.
		const away = drive(49, 60, stop[stop.length - 1].t + 1000, end.km + 0.04);
		const tr2 = [...tr, ...away];
		const d2 = driveState(tr2);
		expect(d2.moving).toBe(true);
		expect(d2.departT).toBeGreaterThan(stop[stop.length - 1].t);
		const led2 = advanceLedger(led, cells, tr2);
		expect(led2.startT).toBe(d2.departT);
		expect(Math.abs(ledgerTotals(led2).deltaS)).toBeLessThan(0.5);
		expect(ledgerTotals(led2).mineS).toBeLessThan(60);
	});

	// A socket gap: the reconnect's fix arrives first and the pieces across the
	// hole are banked on the straight line between its ends; the backfill lands
	// after, inside what is already banked.
	describe('a backfilled hole', () => {
		/** 30 s at 49, 60 s at 20 (the hole's real pace), 30 s at 49: one fix per second. */
		function holeDrive(): TrailFix[] {
			const a = drive(49, 30);
			const b = drive(20, 60, 30_000, a[a.length - 1].km).slice(1);
			const c = drive(49, 30, 90_000, b[b.length - 1].km).slice(1);
			return [...a, ...b, ...c];
		}

		it('banked pieces stay as banked; the ledger carries on from its end, contiguous', () => {
			const real = holeDrive();
			const upTo = (s: number) => real.filter((f) => f.t <= s * 1000);
			// Socket lost after 30 s, back at 95 s.
			const holed = upTo(100).filter((f) => f.t <= 30_000 || f.t >= 95_000);
			const led = advanceLedger(emptyLedger(), cells, holed);
			// The hole's pieces split its 65 s evenly over its km.
			const inHole = led.pieces.filter((p) => p.t0 >= 30_000 && p.t1 <= 95_000);
			expect(inHole.length).toBeGreaterThanOrEqual(3);
			for (const p of inHole) expect(p.mineS).toBeCloseTo(inHole[0].mineS, 6);

			// The hole fills, no newer fix yet: nothing is re-priced.
			expect(advanceLedger(led, cells, upTo(100))).toBe(led);
			// Newer fixes bank from the ledger's end on the filled trail.
			const later = advanceLedger(led, cells, upTo(120));
			expect(later.pieces.slice(0, led.pieces.length)).toEqual(led.pieces);
			expect(later.pieces.length).toBeGreaterThan(led.pieces.length);
			for (let i = 1; i < later.pieces.length; i++)
				expect(later.pieces[i].t0).toBeCloseTo(later.pieces[i - 1].t1, 6);
			const tot = ledgerTotals(later);
			expect(tot.mineS).toBeCloseTo((later.endT! - later.startT!) / 1000, 6);

			// What the filled trail alone would have banked inside the hole: 18 s per
			// 100 m at 20 km/h, not the even split.
			const fresh = advanceLedger(emptyLedger(), cells, upTo(120));
			const slow = fresh.pieces.filter((p) => p.t0 >= 31_000 && p.t1 <= 89_000);
			for (const p of slow) expect(p.mineS).toBeCloseTo(18, 0);
			expect(inHole[0].mineS).not.toBeCloseTo(18, 0);
		});

		it('a stop the backfill reveals inside the hole starts the drive over at its departure', () => {
			const a = drive(49, 30);
			const stop = standing(a[a.length - 1].km, 400, 31_000);
			const away = drive(49, 60, stop[stop.length - 1].t + 1000, a[a.length - 1].km + 0.04);
			const filled = [...a, ...stop, ...away];
			const holed = [...a, ...away.slice(30)];

			// Across the hole the stop reads as a crawl: hundreds of seconds lost.
			const led = advanceLedger(emptyLedger(), cells, holed);
			expect(led.startT).toBe(0);
			expect(ledgerTotals(led).deltaS).toBeGreaterThan(100);

			const d = driveState(filled, led.startT!);
			expect(d.departT).toBeGreaterThan(stop[0].t);
			const after = advanceLedger(led, cells, filled, d);
			expect(after.startT).toBe(d.departT);
			for (const p of after.pieces) expect(p.t0).toBeGreaterThanOrEqual(d.departT!);
			expect(Math.abs(ledgerTotals(after).deltaS)).toBeLessThan(5);
		});
	});
});

describe('projection', () => {
	const piece = (mineS: number, usualS: number | null, stopShare = 0): Piece => ({
		t0: 0,
		t1: mineS * 1000,
		km: 0.1,
		mineS,
		usualS,
		deltaS: usualS === null ? null : mineS - usualS,
		stopShare,
		path: []
	});

	it('pace ratio skips stop pieces and shrinks towards 1 on little evidence', () => {
		// 20 pieces at 1.2x the usual 7.35 s: 147 s usual against a 60 s prior.
		const pcs = Array.from({ length: 20 }, () => piece(7.35 * 1.2, 7.35));
		pcs.push(piece(60, 7.35, 0.8)); // a red light: excluded
		const r = paceRatio(pcs);
		expect(r.raw).toBeCloseTo(1.2, 5);
		expect(r.ratio).toBeCloseTo(1 + 0.2 * (7.35 * 19 / (7.35 * 19 + 60)), 2);
		expect(paceRatio([piece(10, null)]).ratio).toBe(1);
	});

	it('ahead: the ratio scales moving cells only; length with no history at the mean pace', () => {
		const moving = corridor(50, speedCdf({ 49: 1 }));
		const light = corridor(1, speedCdf({ 0.5: 0.9, 37: 0.1 })).map((r) => ({
			...r,
			pos: 50,
			cum_km: 1
		}));
		const cells = cellsFrom([...moving, ...light], SPEED_EDGES);
		// The last cell is M_PER_CELL (17 m) long.
		const p = projectAhead(cells, 0, 1.017, 1.5)!;
		const lightS = 0.017 * cells[50].paceS;
		expect(p.usualS).toBeCloseTo(3600 / 49 + lightS, 0);
		expect(p.projectedS).toBeCloseTo(1.5 * (3600 / 49) + lightS, 0);
		expect(p.coverage).toBeCloseTo(1);
		const half = projectAhead(cellsFrom(moving.slice(0, 25), SPEED_EDGES), 0, 1, 1)!;
		expect(half.coverage).toBeCloseTo(0.5, 2);
		expect(half.usualS).toBeCloseTo(3600 / 49, 0);
	});
});

describe('speed and acceleration against the usual here', () => {
	it('speed: moving band and the live percentile', () => {
		const cdf = speedCdf({ 0.5: 0.5, 41: 0.25, 61: 0.25 });
		const cells = cellsFrom(corridor(5, cdf), SPEED_EDGES);
		const s = speedHere(cells, SPEED_EDGES, 0.05, 50)!;
		expect(s.stopShare).toBeCloseTo(0.5, 2);
		expect(s.q50).toBeGreaterThan(40);
		expect(s.q50).toBeLessThan(62);
		expect(s.pct).toBeCloseTo(0.5, 1);
		expect(speedHere(cells, SPEED_EDGES, 0.05, 2)!.pct).toBeNull();
	});

	it('live acceleration over a 3 s baseline, none below 2 km/h', () => {
		// −1 m/s each second
		const trail: TrailFix[] = Array.from({ length: 10 }, (_, i) => at(i * 0.01, 36 - i * 3.6, i * 1000));
		const a = accelSeries(trail);
		expect(a[a.length - 1].a).toBeCloseTo(-1, 5);
		// A baseline within a second of 3 s counts: the first is at 2 s.
		expect(a[0].t).toBe(2000);
		// The last fix is at 3.6 km/h, its baseline at 14.4: still counted. At 0 it is not.
		trail[9].kmh = 0;
		expect(accelSeries(trail).some((x) => x.t === 9000)).toBe(false);
	});

	it('braking harder than the cell usually sees reads as a high share below it', () => {
		const cells = cellsFrom(
			corridor(10, speedCdf({ 49: 1 }), { acdf: accelCdf(-2, 2) }),
			SPEED_EDGES
		);
		const h = accelHere(cells, ACCEL_EDGES, 0.1, -3)!;
		expect(h.q10).toBeCloseTo(-1.6, 5);
		expect(h.q50).toBeCloseTo(0, 5);
		expect(h.q90).toBeCloseTo(1.6, 5);
		expect(h.pct).toBe(0); // harder than everything recorded here
		expect(h.harder).toBe(1);
		const soft = accelHere(cells, ACCEL_EDGES, 0.1, -1)!;
		expect(soft.pct).toBeCloseTo(0.25, 5);
		// Half of the braking time here (−2..0) is gentler than −1.
		expect(soft.harder).toBeCloseTo(0.5, 5);
		expect(accelHere(cells, ACCEL_EDGES, 0.1, 1.5)!.harder).toBeCloseTo(0.75, 5);
	});

	it('pools neighbouring cells by their time weight', () => {
		const rows = corridor(5, speedCdf({ 49: 1 }), { acdf: accelCdf(-1, 1) });
		rows[3] = { ...rows[3], t: 30, acdf: accelCdf(-3, 1) };
		const cells = cellsFrom(rows, SPEED_EDGES);
		// Around cell 2: cells 0-4, weights 10,10,10,30,10.
		const h = accelHere(cells, ACCEL_EDGES, 0.05, -1)!;
		expect(h.pct).toBeCloseTo((30 * 0.5) / 70, 5);
	});

	it('no acceleration digest: no comparison', () => {
		const cells = cellsFrom(corridor(5, speedCdf({ 49: 1 })), SPEED_EDGES);
		expect(accelHere(cells, ACCEL_EDGES, 0.05, -1)).toBeNull();
	});
});

describe('segments between two km', () => {
	// Ten 10 m hops; the first four are trail (no speed), the last vertex leads nowhere.
	const coords = Array.from({ length: 11 }, (_, i) => [7.4 + i * 1e-4, 47.19] as [number, number]);
	const cumM = coords.map((_, i) => i * 10);
	const kmh = coords.map((_, i) => (i < 4 || i === 10 ? null : 40 + i));

	it('cuts the ends and carries the speed of the vertex each hop leaves', () => {
		const segs = segmentsBetween(coords, cumM, kmh, 0.045, 0.085);
		expect(segs.map((s) => s.speed)).toEqual([44, 45, 46, 47, 48]);
		expect(segs.map((s) => s.idx)).toEqual([0, 1, 2, 3, 4]);
		expect(segs[0].path[0][0]).toBeCloseTo(7.4 + 4.5e-4, 10);
		expect(segs[0].path[1]).toEqual(coords[5]);
		expect(segs[4].path[1][0]).toBeCloseTo(7.4 + 8.5e-4, 10);
	});

	it('leaves out hops with no speed', () => {
		// The device snapped back onto the trail: the stretch starts where speeds do.
		const segs = segmentsBetween(coords, cumM, kmh, 0.025, 0.1);
		expect(segs[0].path[0]).toEqual(coords[4]);
		expect(segs.map((s) => s.speed)).toEqual([44, 45, 46, 47, 48, 49]);
		expect(segs[segs.length - 1].path[1]).toEqual(coords[10]);
	});

	it('is empty with no speeds at all', () => {
		expect(segmentsBetween(coords, cumM, [], 0, 0.1)).toEqual([]);
	});
});

describe('pieces', () => {
	it('carry their own geometry, so a banked piece survives a rebuild', () => {
		const cells = cellsFrom(corridor(50, speedCdf({ 49: 1 })), SPEED_EDGES);
		const ps = piecesAlong(cells, drive(49, 60), 0, 0.8);
		expect(ps).toHaveLength(8);
		expect(ps[0].path[0][0]).toBeCloseTo(7.4, 8);
		expect(ps[0].path[ps[0].path.length - 1][0]).toBeCloseTo(7.4 + 0.1 * LON_PER_KM, 8);
	});

	it("take their geometry from the fixes, not from the corridor's", () => {
		const cells = cellsFrom(corridor(50, speedCdf({ 49: 1 })), SPEED_EDGES);
		// A turn north after 40 m, which no straight corridor has.
		const north = { ...at(0.08, 36, 8000), lon: 7.4 + 0.04 * LON_PER_KM, lat: 47.1904 };
		const trail = [at(0, 36, 0), at(0.04, 36, 4000), north, { ...north, km: 0.12, t: 12000 }];
		const [p] = piecesAlong(cells, trail, 0, 0.1);
		expect(p.path.slice(1, 3)).toEqual([
			[trail[1].lon, trail[1].lat],
			[north.lon, north.lat]
		]);
	});
});

describe('the stretch ahead: projection and when at km', () => {
	const moving = speedCdf({ 36: 1 });
	const stopping = speedCdf({ 1: 0.5, 36: 0.5 });
	// 1 km of cells, a stretch of stop cells and a hole without history.
	const rows = corridor(50, moving).map((r, i) =>
		i >= 20 && i < 25 ? { ...r, cdf: stopping } : r
	);
	const cells = cellsFrom(
		rows.filter((r) => r.pos < 30 || r.pos >= 35),
		SPEED_EDGES
	);
	const trail = drive(36, 20, 1_000_000);
	const km0 = trail[trail.length - 1].km;
	const outlook: Outlook = { cells, fromKm: km0, toKm: 0.9, ratio: 1.3, deltaS: 4 };

	it('gives at every cell the delta projectAhead gives there', () => {
		const pts = projectionPoints(outlook);
		expect(pts[0]).toEqual({ km: km0, v: 4 });
		expect(pts[pts.length - 1].km).toBeCloseTo(0.9, 9);
		expect(pts.length).toBeGreaterThan(20);
		for (const p of pts.slice(1)) {
			const a = projectAhead(cells, km0, p.km, 1.3)!;
			expect(p.v).toBeCloseTo(4 + a.projectedS - a.usualS, 9);
		}
	});

	it('takes the time behind from the trail and counts ago from the newest fix', () => {
		const w = whenAt(trail, outlook, 0.05)!;
		expect(w.ahead).toBe(false);
		expect(w.t).toBeCloseTo(1_005_000, 3);
		expect(!w.ahead && w.agoS).toBeCloseTo(15, 6);
	});

	it('adds the projected seconds to the newest fix ahead', () => {
		const w = whenAt(trail, outlook, 0.6)!;
		const a = projectAhead(cells, km0, 0.6, 1.3)!;
		expect(w).toEqual({
			ahead: true,
			t: 1_020_000 + a.projectedS * 1000,
			usualT: 1_020_000 + a.usualS * 1000,
			inS: a.projectedS,
			deltaS: 4 + a.projectedS - a.usualS
		});
	});

	it('gives no time before the trail, past the predicted end or without an outlook', () => {
		expect(whenAt(trail, outlook, -0.1)).toBeNull();
		expect(whenAt(trail, outlook, 0.95)).toBeNull();
		expect(whenAt(trail, null, 0.6)).toBeNull();
		expect(whenAt([], outlook, 0.1)).toBeNull();
		expect(whenAt(trail, null, 0.1)?.ahead).toBe(false);
	});
});

describe('a drive joined mid-route', () => {
	const cells = cellsFrom(corridor(200, speedCdf({ 49: 1 })), SPEED_EDGES);
	/** 7 min standing at km 0, then 49 km/h. */
	const still = Array.from({ length: 421 }, (_, s) => at(0, 0, s * 1000));
	const away = drive(49, 120, 421_000, 0.014);
	const all = [...still, ...away];
	/** What a page opened a minute into the drive holds. */
	const held = away.slice(60);

	it('marks the ledger departed only when its start was seen as a departure', () => {
		expect(advanceLedger(emptyLedger(), cells, held).departed).toBe(false);
		const led = advanceLedger(emptyLedger(), cells, all);
		expect(led.departed).toBe(true);
		expect(led.startT).toBe(driveState(all).departT);
		expect(emptyLedger().departed).toBe(false);
	});

	it('finds the departure in fetched fixes that run on to the held ones', () => {
		expect(departureIn(all, held)).toBe(driveState(all).departT);
		expect(departureIn(all.slice(0, 450), held)).toBeNull();
		expect(departureIn(away, held)).toBeNull();
	});
});
