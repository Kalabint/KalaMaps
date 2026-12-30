/**
 * Live delta: a moving device against the history of the road it is on.
 *
 * Input is what the fly-by already holds: route-stats' priced positions along
 * the corridor (trail ++ prediction) and the device's own fixes, both on the
 * feed's distance axis (feedDistance.ts): a fix's km is the distance it has
 * driven, not a position snapped onto the corridor, and the cells' km lie on
 * the same axis. Everything here is pure, so the page only draws.
 *
 * Usual time is time-weighted: the per-cell speed digest weights each speed by
 * the seconds spent at it, so total time over total distance in a cell is
 * 1 / E_t[v] = t / sum_speed. Pricing a stretch at Σ len / mean_t(v) is the average traversal
 * time including the waits a cell usually has (a red light's stop mass). A
 * median would put a light cell's usual speed near 0 and read every green as a
 * gain; a distance-weighted reference would drop the waits and read every light
 * as a loss. The mean is floored at MIN_TRAVERSAL_KMH, so a stretch someone stood
 * still on (a phone left by the road) cannot price as hours.
 *
 * Usual speed (the band) is the time-weighted distribution above MOVING_KMH,
 * so a live 1 Hz sample, itself a time sample, lands on its own percentile; the
 * time below MOVING_KMH is reported apart as the cell's stop share.
 */
import type { SpeedPositionRow } from '$lib/components/insights/routeChart';
import { M_PER_CELL } from '$lib/utils/routeStatsChunked';
import { haversineM, mergeByTime } from '$lib/utils/flybyCorridor';
import { MIN_TRIP_EXTENT_M, STOP_S } from '$lib/shared/trips';

/** km/h below which history counts as standing: the ingestor's dwell chord speed. */
export const MOVING_KMH = 5;
/** Floor on a cell's mean speed when pricing, km/h: the route ETA's own (bp_route_eta.py), so standing history costs at most 720 s/km. */
export const MIN_TRAVERSAL_KMH = 5;
/** Length of a delta piece, metres. */
export const PIECE_M = 100;
/** Share of a piece that must have history before it is priced. */
export const MIN_PIECE_COVER = 0.5;
export { STOP_S };
/** Recent travelled distance the pace ratio is fitted on, km. */
export const RATIO_WINDOW_KM = 2;
/** Usual seconds that weigh as much as the prior ratio of 1. */
export const RATIO_PRIOR_S = 60;
/** Stop share above which a cell keeps its usual time in a projection. */
export const LOW_STOP = 0.2;
/** Live acceleration baseline, seconds: (v_t − v_{t−3}) / 3. */
export const ACCEL_BASELINE_S = 3;
/** Both speeds at least this for an acceleration, km/h: the ingestor's own floor. */
export const ACCEL_MIN_KMH = 2;
/** Cells either side merged into the acceleration reference. */
export const ACCEL_POOL = 2;

/** One live fix: km on the distance axis, speed, fix time (epoch ms), position as reported. */
export interface TrailFix {
	km: number;
	kmh: number;
	t: number;
	lon: number;
	lat: number;
}

/** One priced cell along the corridor. */
export interface Cell {
	km0: number;
	km1: number;
	/** Usual time per km, s: 3600 / mean_t(v). */
	paceS: number;
	/** Share of the cell's time below MOVING_KMH. */
	stopShare: number;
	/** Moving speed at the 10th/50th/90th percentile, km/h; null when nothing moves here. */
	q10: number | null;
	q50: number | null;
	q90: number | null;
	cdf: number[];
	acdf: number[] | null;
	/** Σ Δt behind the digest, s: the weight when merging cells. */
	w: number;
	n: number;
	hour: boolean;
}

/** CDF value at `v`, linear between edges; clamped to the first and last edge. */
export function cdfAt(cdf: readonly number[], edges: readonly number[], v: number): number {
	if (v <= edges[0]) return cdf[0];
	for (let k = 1; k < edges.length; k++)
		if (v <= edges[k])
			return cdf[k - 1] + ((cdf[k] - cdf[k - 1]) * (v - edges[k - 1])) / (edges[k] - edges[k - 1]);
	return cdf[cdf.length - 1];
}

/** Value at which the CDF reaches `target`, linear between edges, inside the edge range. */
export function valueAtCdf(
	cdf: readonly number[],
	edges: readonly number[],
	target: number
): number {
	if (target <= cdf[0]) return edges[0];
	for (let k = 1; k < cdf.length; k++) {
		if (cdf[k] >= target) {
			const span = cdf[k] - cdf[k - 1];
			return (
				edges[k - 1] + (edges[k] - edges[k - 1]) * (span > 0 ? (target - cdf[k - 1]) / span : 0)
			);
		}
	}
	return edges[edges.length - 1];
}

/** Time-weighted mean speed of a speed CDF, km/h (bucket midpoints; mass past the last edge dropped). */
export function meanKmh(cdf: readonly number[], edges: readonly number[]): number {
	let m = 0;
	for (let k = 0; k + 1 < edges.length; k++)
		m += (cdf[k + 1] - cdf[k]) * ((edges[k] + edges[k + 1]) / 2);
	const total = cdf[cdf.length - 1];
	return total > 0 ? m / total : 0;
}

/** Percentile (0..1) of `kmh` within the moving part of a speed CDF; null when nothing moves. */
export function movingPercentile(
	cdf: readonly number[],
	edges: readonly number[],
	kmh: number
): number | null {
	const lo = cdfAt(cdf, edges, MOVING_KMH);
	const total = cdf[cdf.length - 1];
	if (!(total - lo > 1e-9)) return null;
	return Math.min(1, Math.max(0, (cdfAt(cdf, edges, kmh) - lo) / (total - lo)));
}

function movingQuantile(
	cdf: readonly number[],
	edges: readonly number[],
	q: number
): number | null {
	const lo = cdfAt(cdf, edges, MOVING_KMH);
	const total = cdf[cdf.length - 1];
	if (!(total - lo > 1e-9)) return null;
	return valueAtCdf(cdf, edges, lo + q * (total - lo));
}

/**
 * route-stats positions → cells with their km span. A position's cell ends where
 * the next cell of the unroll starts; when that one is unpriced (absent) the
 * stretch between two priced positions is split equally over the cells between
 * them, which is how fuposta's unroll apportions it.
 */
export function cellsFrom(
	positions: readonly SpeedPositionRow[],
	edges: readonly number[]
): Cell[] {
	const sorted = [...positions].sort((a, b) => a.pos - b.pos);
	return sorted.map((p, i) => {
		const next = sorted[i + 1];
		const km1 = next
			? p.cum_km + (next.cum_km - p.cum_km) / (next.pos - p.pos)
			: p.cum_km + M_PER_CELL / 1000;
		// Exact when route-stats sent the sum; the CDF's bucket midpoints otherwise.
		const mean = p.sum_speed !== undefined && p.t > 0 ? p.sum_speed / p.t : meanKmh(p.cdf, edges);
		const total = p.cdf[p.cdf.length - 1];
		// History (seconds, or a CDF mean) prices; a mean of 0 with seconds behind it is standing.
		const priced = Number.isFinite(mean) && (p.t > 0 || mean > 0);
		return {
			km0: p.cum_km,
			km1,
			paceS: priced ? 3600 / Math.max(mean, MIN_TRAVERSAL_KMH) : Infinity,
			stopShare: total > 0 ? cdfAt(p.cdf, edges, MOVING_KMH) / total : 0,
			q10: movingQuantile(p.cdf, edges, 0.1),
			q50: movingQuantile(p.cdf, edges, 0.5),
			q90: movingQuantile(p.cdf, edges, 0.9),
			cdf: p.cdf,
			acdf: p.acdf ?? null,
			w: p.t,
			n: p.n,
			hour: p.hour === true
		};
	});
}

/** Index of the cell holding `km`, or -1 off every cell. */
export function cellIndexAt(cells: readonly Cell[], km: number): number {
	let lo = 0;
	let hi = cells.length - 1;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		if (km < cells[mid].km0) hi = mid - 1;
		else if (km >= cells[mid].km1) lo = mid + 1;
		else return mid;
	}
	return -1;
}

/** When the trail first reached `km` (epoch ms), interpolated; null outside the trail. */
export function timeAtKm(trail: readonly TrailFix[], km: number): number | null {
	if (!trail.length || km < trail[0].km) return null;
	let env = trail[0].km;
	if (env >= km) return trail[0].t;
	for (let i = 1; i < trail.length; i++) {
		const prev = env;
		env = Math.max(env, trail[i].km);
		if (env >= km) {
			const f = env > prev ? (km - prev) / (env - prev) : 1;
			return trail[i - 1].t + f * (trail[i].t - trail[i - 1].t);
		}
	}
	return null;
}

/** Where on the corridor the trail was at time `t`; null outside the trail's time span. */
export function kmAtTime(trail: readonly TrailFix[], t: number): number | null {
	if (!trail.length || t < trail[0].t || t > trail[trail.length - 1].t) return null;
	let env = trail[0].km;
	for (let i = 1; i < trail.length; i++) {
		const prevEnv = env;
		env = Math.max(env, trail[i].km);
		if (trail[i].t >= t) {
			const span = trail[i].t - trail[i - 1].t;
			return prevEnv + (span > 0 ? (env - prevEnv) * ((t - trail[i - 1].t) / span) : env - prevEnv);
		}
	}
	return env;
}

/** Usual seconds over [a, b) from the cells overlapping it, and the km of it that had history. */
export function usualOver(
	cells: readonly Cell[],
	a: number,
	b: number
): { s: number; coveredKm: number; stopShare: number } {
	let s = 0;
	let covered = 0;
	let stop = 0;
	let i = Math.max(0, cellIndexAt(cells, a));
	if (cellIndexAt(cells, a) < 0) i = cells.findIndex((c) => c.km1 > a);
	for (; i >= 0 && i < cells.length && cells[i].km0 < b; i++) {
		const c = cells[i];
		const ov = Math.min(b, c.km1) - Math.max(a, c.km0);
		if (ov <= 0 || !Number.isFinite(c.paceS)) continue;
		s += ov * c.paceS;
		covered += ov;
		stop += ov * c.stopShare;
	}
	return { s, coveredKm: covered, stopShare: covered > 0 ? stop / covered : 0 };
}

/** One piece of the drive, priced against the usual. */
export interface Piece {
	t0: number;
	t1: number;
	km: number;
	/** The device's own seconds over the piece. */
	mineS: number;
	/** Usual seconds over the piece; null below MIN_PIECE_COVER of history. */
	usualS: number | null;
	deltaS: number | null;
	stopShare: number;
	/** The piece's geometry from the device's fixes, ends interpolated: [lon, lat] pairs. */
	path: [number, number][];
}

/** The point `m` metres along the corridor on the hop from vertex i to i + 1, clamped to it. */
function onHop(
	coords: readonly [number, number][],
	cumM: readonly number[],
	i: number,
	m: number
): [number, number] {
	const span = cumM[i + 1] - cumM[i];
	const f = span > 0 ? Math.min(1, Math.max(0, (m - cumM[i]) / span)) : 0;
	return [
		coords[i][0] + f * (coords[i + 1][0] - coords[i][0]),
		coords[i][1] + f * (coords[i + 1][1] - coords[i][1])
	];
}

/** Corridor geometry between two km, ends interpolated. */
export function pathBetween(
	coords: readonly [number, number][],
	cumM: readonly number[],
	a: number,
	b: number
): [number, number][] {
	const at = (km: number): [number, number] => {
		const m = km * 1000;
		let i = 1;
		while (i < cumM.length - 1 && cumM[i] < m) i++;
		return onHop(coords, cumM, i - 1, m);
	};
	if (coords.length < 2) return [];
	const out: [number, number][] = [at(a)];
	for (let i = 0; i < coords.length; i++)
		if (cumM[i] > a * 1000 && cumM[i] < b * 1000) out.push(coords[i]);
	out.push(at(b));
	return out;
}

/**
 * The corridor between two km as track-line segments, one per hop, ends
 * interpolated: each carries `kmh` of the vertex it leaves (aligned with
 * coords, as FlyByState.predictedKmh). A hop with no speed is left out.
 */
export function segmentsBetween(
	coords: readonly [number, number][],
	cumM: readonly number[],
	kmh: readonly (number | null)[],
	a: number,
	b: number
): { idx: number; path: [number, number][]; speed: number }[] {
	const am = a * 1000;
	const bm = b * 1000;
	const out: { idx: number; path: [number, number][]; speed: number }[] = [];
	for (let i = 0; i + 1 < coords.length; i++) {
		const v = kmh[i];
		if (v == null || !(cumM[i + 1] > am) || !(cumM[i] < bm)) continue;
		out.push({
			idx: out.length,
			path: [
				cumM[i] < am ? onHop(coords, cumM, i, am) : coords[i],
				cumM[i + 1] > bm ? onHop(coords, cumM, i, bm) : coords[i + 1]
			],
			speed: v
		});
	}
	return out;
}

/**
 * Whole pieces of PIECE_M the trail has fully passed between fromKm and toKm.
 * Times run forward from `fromT`: a piece starts no earlier than the one before
 * it ended, so the pieces' own seconds never add up to more than the time
 * elapsed, whatever km the trail reports.
 */
export function piecesAlong(
	cells: readonly Cell[],
	trail: readonly TrailFix[],
	fromKm: number,
	toKm: number,
	pieceKm = PIECE_M / 1000,
	fromT = -Infinity
): Piece[] {
	const out: Piece[] = [];
	// Driven geometry comes from the fixes: past the point the corridor was built
	// at, its vertices are a prediction.
	const coords = trail.map((f): [number, number] => [f.lon, f.lat]);
	const cumM = trail.map((f) => f.km * 1000);
	let prevT = fromT;
	for (let a = fromKm; a + pieceKm <= toKm + 1e-9; a += pieceKm) {
		const b = a + pieceKm;
		const ta = timeAtKm(trail, a);
		const tb = timeAtKm(trail, b);
		if (ta === null || tb === null) break;
		const t0 = Math.max(ta, prevT);
		const t1 = Math.max(tb, t0);
		prevT = t1;
		const u = usualOver(cells, a, b);
		const priced = u.coveredKm >= pieceKm * MIN_PIECE_COVER;
		const usualS = priced ? (u.s / u.coveredKm) * pieceKm : null;
		const mineS = (t1 - t0) / 1000;
		out.push({
			t0,
			t1,
			km: pieceKm,
			mineS,
			usualS,
			deltaS: usualS === null ? null : mineS - usualS,
			stopShare: u.stopShare,
			path: pathBetween(coords, cumM, a, b)
		});
	}
	return out;
}

/**
 * Whether the device stood at fix i: every fix of the STOP_S before it lies within
 * MIN_TRIP_EXTENT_M of it. Reported position, not corridor km and not speed: a
 * standing phone reports speeds of several km/h and snaps to whichever corridor
 * vertex its scatter lands nearest. null when the trail does not reach STOP_S back.
 */
export function standingAt(trail: readonly TrailFix[], i: number): boolean | null {
	const from = trail[i].t - STOP_S * 1000;
	for (let j = i - 1; j >= 0; j--) {
		const f = trail[j];
		if (haversineM(f.lon, f.lat, trail[i].lon, trail[i].lat) > MIN_TRIP_EXTENT_M) return false;
		if (f.t <= from) return true;
	}
	return null;
}

/** On a drive or not, and since when. */
export interface DriveState {
	moving: boolean;
	/** Moving: the last fix the device still stood at (the drive starts after it); null if it never stood in the trail. */
	departT: number | null;
	/** Standing: the first fix inside MIN_TRIP_EXTENT_M of where it stands; the trail's first when it never left. */
	arriveT: number | null;
}

/**
 * Standing now or on a drive, from displacement over time (standingAt). A trail
 * too short to tell is a drive only once it has gone MIN_TRIP_EXTENT_M.
 * `since` bounds the backward search for the departure, epoch ms.
 */
export function driveState(trail: readonly TrailFix[], since = -Infinity): DriveState {
	if (!trail.length) return { moving: false, departT: null, arriveT: null };
	const last = trail.length - 1;
	const here = trail[last];
	const away = (f: TrailFix) => haversineM(f.lon, f.lat, here.lon, here.lat) > MIN_TRIP_EXTENT_M;
	const now = standingAt(trail, last);
	if (now === true || (now === null && !trail.some(away))) {
		let k = last;
		while (k > 0 && !away(trail[k - 1])) k--;
		return { moving: false, departT: null, arriveT: trail[k].t };
	}
	for (let i = last - 1; i >= 0 && trail[i].t > since; i--)
		if (standingAt(trail, i) === true) return { moving: true, departT: trail[i].t, arriveT: null };
	return { moving: true, departT: null, arriveT: null };
}

/**
 * The departure of the drive under way, read by driveState from `fetched` and
 * the `held` fixes together: for a page that holds the drive from mid-route
 * only. null when none is seen, or `fetched` stops short of the held ones.
 */
export function departureIn(
	fetched: readonly { t: number; lon: number; lat: number }[],
	held: readonly { t: number; lon: number; lat: number }[]
): number | null {
	if (!fetched.length || !held.length || fetched[fetched.length - 1].t < held[0].t) return null;
	const all = mergeByTime(fetched, held).map((f) => ({ ...f, km: 0, kmh: 0 }));
	return driveState(all).departT;
}

/**
 * Whether the trail shows the standstill driveState reports: it covers STOP_S,
 * or a drive ended in it. Short of both, "not moving" may be a car only just
 * followed, and nothing is to be said yet.
 */
export function standingShown(trail: readonly TrailFix[], drive: DriveState): boolean {
	if (drive.moving || drive.arriveT === null) return false;
	return drive.arriveT > trail[0].t || trail[trail.length - 1].t - trail[0].t >= STOP_S * 1000;
}

/** The trail's furthest reach from its newest fix, m: what a short trail needs to be a drive. */
export function displacementM(trail: readonly TrailFix[]): number {
	const here = trail[trail.length - 1];
	return trail.reduce((m, f) => Math.max(m, haversineM(f.lon, f.lat, here.lon, here.lat)), 0);
}

/**
 * The drive so far, piece by piece. Keyed by time, not km: the corridor and its
 * km origin change on every rebuild, the clock of a passed piece does not.
 */
export interface Ledger {
	startT: number | null;
	endT: number | null;
	pieces: Piece[];
	/** startT is a departure that was seen, not where the trail happens to begin. */
	departed: boolean;
}

export function emptyLedger(): Ledger {
	return { startT: null, endT: null, pieces: [], departed: false };
}

/**
 * Banks the pieces passed since the ledger's end on the current corridor, while
 * the device is on a drive (driveState). Standing banks nothing; moving off a
 * standstill starts a new ledger at the departure.
 */
export function advanceLedger(
	led: Ledger,
	cells: readonly Cell[],
	trail: readonly TrailFix[],
	drive: DriveState = driveState(trail, led.startT ?? -Infinity),
	/**
	 * Axis km up to which the corridor is priced. Pieces past it wait for the next
	 * rebuild: banking them now would fix them as unpriced for good.
	 */
	pricedUntilKm = Infinity
): Ledger {
	if (trail.length < 2 || !drive.moving) return led;
	let next = led;
	if (drive.departT !== null && (next.startT === null || drive.departT > next.startT))
		next = { startT: drive.departT, endT: drive.departT, pieces: [], departed: true };
	if (next.endT === null)
		next = { startT: trail[0].t, endT: trail[0].t, pieces: [], departed: false };
	// A rebuild's trail ends at the fix it was started on, so it can end before
	// pieces already banked from fixes that arrived while it ran: wait for it.
	if (next.endT! >= trail[trail.length - 1].t) return next;
	// Banked past the trail's start (trimmed off): carry on from where the trail begins.
	const fromKm = next.endT! < trail[0].t ? trail[0].km : kmAtTime(trail, next.endT!)!;
	const nowKm = Math.min(
		pricedUntilKm,
		trail.reduce((m, f) => Math.max(m, f.km), -Infinity)
	);
	const fresh = piecesAlong(cells, trail, fromKm, nowKm, undefined, next.endT!);
	if (!fresh.length) return next;
	return { ...next, endT: fresh[fresh.length - 1].t1, pieces: [...next.pieces, ...fresh] };
}

/**
 * The drive past the last banked piece, from that piece's end to the newest
 * fix: what the line of the drive still lacks to reach the device.
 */
export function openPath(led: Ledger, trail: readonly TrailFix[]): [number, number][] {
	const { endT, pieces } = led;
	if (endT === null) return [];
	const fixes = trail.filter((f) => f.t > endT).map((f): [number, number] => [f.lon, f.lat]);
	// A trail trimmed past the ledger's end does not join it: a chord is no road.
	const from = trail.length && trail[0].t <= endT ? pieces.at(-1)?.path.at(-1) : undefined;
	return from ? [from, ...fixes] : fixes;
}

/**
 * Running totals of a ledger, plus the open stretch from its end to the device.
 * `untilT` keeps only pieces that ended by then: a finished drive's total without
 * the minutes of standing banked before the standstill was recognised.
 */
export function ledgerTotals(
	led: Ledger,
	open: { mineS: number; usualS: number | null; km: number } | null = null,
	untilT = Infinity
): { deltaS: number; km: number; pricedKm: number; mineS: number; usualS: number } {
	let deltaS = 0;
	let km = 0;
	let pricedKm = 0;
	let mineS = 0;
	let usualS = 0;
	for (const p of [...led.pieces.filter((x) => x.t1 <= untilT), ...(open ? [open] : [])]) {
		km += p.km;
		if (p.usualS === null) continue;
		pricedKm += p.km;
		mineS += p.mineS;
		usualS += p.usualS;
		deltaS += p.mineS - p.usualS;
	}
	return { deltaS, km, pricedKm, mineS, usualS };
}

/**
 * My time over the usual on the recent low-stop pieces, shrunk towards 1.
 *
 * A red light is an additive delay; fitted as a factor it would scale everything
 * ahead. So stop cells are left out of the fit, and the ratio leans on 1 until
 * the window holds RATIO_PRIOR_S of usual time.
 */
export function paceRatio(
	pieces: readonly Piece[],
	windowKm = RATIO_WINDOW_KM
): { ratio: number; raw: number | null; usualS: number } {
	let mine = 0;
	let usual = 0;
	let km = 0;
	for (let i = pieces.length - 1; i >= 0 && km < windowKm; i--) {
		const p = pieces[i];
		km += p.km;
		if (p.usualS === null || p.stopShare > LOW_STOP) continue;
		mine += p.mineS;
		usual += p.usualS;
	}
	if (usual <= 0) return { ratio: 1, raw: null, usualS: 0 };
	const raw = mine / usual;
	const shrunk = 1 + (raw - 1) * (usual / (usual + RATIO_PRIOR_S));
	return { ratio: Math.min(2, Math.max(0.5, shrunk)), raw, usualS: usual };
}

/**
 * The stretch ahead [fromKm, toKm]: usual seconds, and projected seconds with the
 * pace ratio applied to its low-stop cells. Length without history is priced at
 * the mean pace of the length with history, and reported as `coverage`.
 */
export function projectAhead(
	cells: readonly Cell[],
	fromKm: number,
	toKm: number,
	ratio: number
): { usualS: number; projectedS: number; coverage: number; km: number } | null {
	const len = toKm - fromKm;
	if (!(len > 0)) return null;
	let usual = 0;
	let proj = 0;
	let covered = 0;
	for (const c of cells) {
		const ov = Math.min(toKm, c.km1) - Math.max(fromKm, c.km0);
		if (ov <= 0 || !Number.isFinite(c.paceS)) continue;
		const s = ov * c.paceS;
		usual += s;
		proj += c.stopShare > LOW_STOP ? s : s * ratio;
		covered += ov;
	}
	if (covered <= 0) return null;
	const fill = len / covered;
	return { usualS: usual * fill, projectedS: proj * fill, coverage: covered / len, km: len };
}

/** Speed now against the usual moving speed of the cell under the device. */
export function speedHere(
	cells: readonly Cell[],
	edges: readonly number[],
	km: number,
	kmh: number
): {
	q10: number;
	q50: number;
	q90: number;
	pct: number | null;
	stopShare: number;
	hour: boolean;
	n: number;
} | null {
	const i = cellIndexAt(cells, km);
	if (i < 0) return null;
	const c = cells[i];
	if (c.q10 === null || c.q50 === null || c.q90 === null) return null;
	return {
		q10: c.q10,
		q50: c.q50,
		q90: c.q90,
		pct: kmh >= MOVING_KMH ? movingPercentile(c.cdf, edges, kmh) : null,
		stopShare: c.stopShare,
		hour: c.hour,
		n: c.n
	};
}

/**
 * The device's acceleration at each fix over ACCEL_BASELINE_S, m/s²: the
 * ingestor's (v_next − v) / dt on a fixed baseline, so 1 km/h steps of an
 * integer speedometer do not hop the value by 0.28 m/s². None while either speed
 * is under ACCEL_MIN_KMH.
 */
export function accelSeries(
	trail: readonly TrailFix[],
	baselineS = ACCEL_BASELINE_S
): { km: number; t: number; a: number }[] {
	const out: { km: number; t: number; a: number }[] = [];
	let j = 0;
	for (let i = 1; i < trail.length; i++) {
		const target = trail[i].t - baselineS * 1000;
		while (j + 1 < i && trail[j + 1].t <= target) j++;
		const dt = (trail[i].t - trail[j].t) / 1000;
		// The baseline back fix must sit within a second of the baseline.
		if (dt < baselineS - 1 || dt > baselineS + 1) continue;
		if (Math.min(trail[i].kmh, trail[j].kmh) < ACCEL_MIN_KMH) continue;
		const a = (trail[i].kmh - trail[j].kmh) / 3.6 / dt;
		out.push({ km: trail[i].km, t: trail[i].t, a: Math.max(-15, Math.min(15, a)) });
	}
	return out;
}

/** The acceleration CDF around `km`: ACCEL_POOL cells either side, merged by their time weight. */
export function accelCdfAt(cells: readonly Cell[], km: number, pool = ACCEL_POOL): number[] | null {
	const i = cellIndexAt(cells, km);
	if (i < 0) return null;
	let merged: number[] | null = null;
	let w = 0;
	for (let k = Math.max(0, i - pool); k <= Math.min(cells.length - 1, i + pool); k++) {
		const c = cells[k];
		if (!c.acdf || !(c.w > 0)) continue;
		if (!merged) merged = new Array<number>(c.acdf.length).fill(0);
		for (let e = 0; e < c.acdf.length; e++) merged[e] += c.acdf[e] * c.w;
		w += c.w;
	}
	return merged && w > 0 ? merged.map((v) => v / w) : null;
}

/** Acceleration now against the usual here: the p10–p90 band, median and the live value's percentile. */
export function accelHere(
	cells: readonly Cell[],
	accelEdges: readonly number[],
	km: number,
	a: number | null
): {
	q10: number;
	q50: number;
	q90: number;
	pct: number | null;
	harder: number | null;
} | null {
	const cdf = accelCdfAt(cells, km);
	if (!cdf) return null;
	const total = cdf[cdf.length - 1];
	if (!(total > 0)) return null;
	const at = a === null ? null : cdfAt(cdf, accelEdges, a);
	const zero = cdfAt(cdf, accelEdges, 0);
	return {
		q10: valueAtCdf(cdf, accelEdges, 0.1 * total),
		q50: valueAtCdf(cdf, accelEdges, 0.5 * total),
		q90: valueAtCdf(cdf, accelEdges, 0.9 * total),
		pct: at === null ? null : at / total,
		// Within the same side only: of the time spent braking here, the share braking
		// less hard than `a` (accelerating: the same against the time accelerating).
		harder: harderShare(at, zero, total, a)
	};
}

function harderShare(
	at: number | null,
	zero: number,
	total: number,
	a: number | null
): number | null {
	if (at === null || a === null || a === 0) return null;
	if (a < 0) return zero > 1e-9 ? (zero - at) / zero : null;
	return total - zero > 1e-9 ? (at - zero) / (total - zero) : null;
}

/** The stretch ahead as priced now: what the projected delta line and a place ahead read. */
export interface Outlook {
	cells: readonly Cell[];
	/** The newest fix's km. */
	fromKm: number;
	/** Where the predicted path ends. */
	toKm: number;
	/** The pace ratio (paceRatio). */
	ratio: number;
	/** The running delta at fromKm, s. */
	deltaS: number;
}

/**
 * The projected delta at the end of every cell ahead: at each, deltaS plus
 * projectAhead's projected minus usual seconds up to there, summed in one pass.
 */
export function projectionPoints(o: Outlook): { km: number; v: number }[] {
	const out = [{ km: o.fromKm, v: o.deltaS }];
	let extra = 0;
	let covered = 0;
	for (const c of o.cells) {
		if (c.km0 >= o.toKm) break;
		const b = Math.min(o.toKm, c.km1);
		const ov = b - Math.max(o.fromKm, c.km0);
		if (ov <= 0) continue;
		if (Number.isFinite(c.paceS)) {
			const s = ov * c.paceS;
			extra += c.stopShare > LOW_STOP ? 0 : s * o.ratio - s;
			covered += ov;
		}
		if (covered > 0) out.push({ km: b, v: o.deltaS + (extra * (b - o.fromKm)) / covered });
	}
	return out;
}

/** When the device was, or is expected to be, at a place. */
export type When =
	| { ahead: false; t: number; agoS: number }
	| { ahead: true; t: number; usualT: number; inS: number; deltaS: number };

/**
 * When at `km`. Up to the newest fix: the trail's own time. Past it: the newest
 * fix's time plus the projected seconds. "ago" and "in" count from the newest
 * fix, not from this clock: the feed may run on another one. Null before the
 * trail, past the predicted end, and ahead without an outlook or any history.
 */
export function whenAt(
	trail: readonly TrailFix[],
	outlook: Outlook | null,
	km: number
): When | null {
	const newest = trail[trail.length - 1];
	if (!newest) return null;
	if (km <= newest.km) {
		const t = timeAtKm(trail, km);
		return t === null ? null : { ahead: false, t, agoS: (newest.t - t) / 1000 };
	}
	if (!outlook || km > outlook.toKm) return null;
	const p = projectAhead(outlook.cells, outlook.fromKm, km, outlook.ratio);
	if (!p) return null;
	return {
		ahead: true,
		t: newest.t + p.projectedS * 1000,
		usualT: newest.t + p.usualS * 1000,
		inS: p.projectedS,
		deltaS: outlook.deltaS + p.projectedS - p.usualS
	};
}

/** A time of day, to the second. */
export const clock = (ms: number) =>
	new Date(ms).toLocaleTimeString([], {
		hour: '2-digit',
		minute: '2-digit',
		second: '2-digit',
		hourCycle: 'h23'
	});
/** Seconds → "m:ss", without a sign. */
export const mmss = (s: number) => {
	const a = Math.round(Math.abs(s));
	return `${Math.floor(a / 60)}:${String(a % 60).padStart(2, '0')}`;
};
