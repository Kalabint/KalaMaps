/**
 * The numbers behind the map page's route strip: one small chart of the 500 m
 * behind and the 1 km ahead of the followed device, read from the fly-by state
 * the Route analysis and Live delta pages already hold. Nothing here fetches or
 * draws; the component only turns these km/km/h points into pixels.
 */
import type { FlyByState } from '$lib/utils/flybyCorridor';
import type { SpeedPositionRow } from '$lib/components/stats/routeChart';
import {
	cellIndexAt,
	MIN_PIECE_COVER,
	PIECE_M,
	timeAtKm,
	usualOver,
	valueAtCdf,
	type Cell
} from '$lib/utils/liveDelta';

/** Route shown behind the device, km. */
export const BACK_KM = 0.5;
/** Route shown ahead of the device, km. */
export const AHEAD_KM = 1;
/** Time-of-day slice of the history: the newest fix's UTC hour, all hours where a cell is too thin. */
export const stripStats = (fix: { t: number }) => ({
	hour: new Date(fix.t).getUTCHours(),
	hour_fallback: true
});

/** Time lost under this many seconds reads "as usual". */
const AS_USUAL_S = 1;
/** Cells closer than this are one run, km; route-stats leaves holes where nothing was driven. */
const RUN_GAP_KM = 1e-4;

export interface KmPoint {
	km: number;
	kmh: number;
}

export interface BandPoint {
	km: number;
	p05: number;
	p25: number;
	p50: number;
	p75: number;
	p95: number;
}

export interface StripGeometry {
	fromKm: number;
	nowKm: number;
	toKm: number;
	/** Runs of the usual speed, each unbroken by a hole in the history. */
	band: BandPoint[][];
	own: KmPoint[];
	predicted: KmPoint[];
	/** The speed axis, km/h: zoomed to the values shown (speedAxis). */
	lo: number;
	hi: number;
	ticks: number[];
	/** How well the history under the device stands; null where there is none. */
	quality: Quality | null;
	/** Seconds lost (+) or won (-) against the usual over the stretch behind; null without history. */
	deltaS: number | null;
}

export function windowKm(positionKm: number): { fromKm: number; nowKm: number; toKm: number } {
	return { fromKm: positionKm - BACK_KM, nowKm: positionKm, toKm: positionKm + AHEAD_KM };
}

/**
 * The usual speed per cell inside the window. Quantiles come from the whole
 * speed CDF, standing included, like the delta's pace: a band that skipped the
 * stops would promise a speed the usual drive does not reach.
 */
export function bandPoints(
	cells: readonly Cell[],
	edges: readonly number[],
	fromKm: number,
	toKm: number
): BandPoint[][] {
	const runs: BandPoint[][] = [];
	let prevEnd = -Infinity;
	for (const c of cells) {
		if (c.km1 <= fromKm || c.km0 >= toKm) continue;
		const total = c.cdf[c.cdf.length - 1];
		if (!Number.isFinite(c.paceS) || !(total > 0)) continue;
		const point: BandPoint = {
			km: (Math.max(c.km0, fromKm) + Math.min(c.km1, toKm)) / 2,
			p05: valueAtCdf(c.cdf, edges, 0.05 * total),
			p25: valueAtCdf(c.cdf, edges, 0.25 * total),
			p50: valueAtCdf(c.cdf, edges, 0.5 * total),
			p75: valueAtCdf(c.cdf, edges, 0.75 * total),
			p95: valueAtCdf(c.cdf, edges, 0.95 * total)
		};
		if (!runs.length || c.km0 - prevEnd > RUN_GAP_KM) runs.push([]);
		runs[runs.length - 1].push(point);
		prevEnd = c.km1;
	}
	return runs;
}

/** The device's own fixes from `fromKm` to its position. */
export function ownPoints(trail: FlyByState['trail'], fromKm: number, nowKm: number): KmPoint[] {
	return trail
		.filter((f) => f.km >= fromKm && f.km <= nowKm)
		.map((f) => ({ km: f.km, kmh: f.kmh }));
}

/**
 * predict-path's speed along the corridor, from where the prediction starts to
 * the window's end. `predictedKmh[i]` is the speed leaving vertex i, null on the
 * trail, so it is read at the vertex's own axis position.
 */
export function predictedPoints(
	state: Pick<FlyByState, 'cumM' | 'predictedKmh' | 'predictionFromKm'>,
	nowKm: number,
	toKm: number
): KmPoint[] {
	if (state.predictionFromKm === null) return [];
	const start = Math.max(state.predictionFromKm, nowKm);
	const out: KmPoint[] = [];
	state.predictedKmh.forEach((kmh, i) => {
		const km = state.cumM[i] / 1000;
		if (kmh !== null && km >= start && km <= toKm) out.push({ km, kmh });
	});
	return out;
}

/**
 * Seconds this drive took over the stretch behind, less the usual for it; null
 * where history covers too little of the stretch or the trail too little to say.
 * The stretch is cut at the trail's start, so a drive just begun is judged on
 * what it has.
 */
export function deltaBehind(
	trail: FlyByState['trail'],
	cells: readonly Cell[],
	nowKm: number
): number | null {
	if (!trail.length) return null;
	const from = Math.max(nowKm - BACK_KM, trail[0].km);
	const len = nowKm - from;
	if (!(len >= PIECE_M / 1000)) return null;
	const t0 = timeAtKm(trail, from);
	const t1 = timeAtKm(trail, nowKm);
	if (t0 === null || t1 === null) return null;
	const usual = usualOver(cells, from, nowKm);
	if (usual.coveredKm < len * MIN_PIECE_COVER) return null;
	// Priced on the covered part, scaled to the whole stretch, as Live delta's open piece.
	return (t1 - t0) / 1000 - (usual.s / usual.coveredKm) * len;
}

/** Padding around the shown values, at least this many km/h: a flat line still gets a visible span. */
const MIN_PAD_KMH = 3;

/**
 * The speed axis zoomed to the values shown: their span plus a little padding,
 * rounded out to a tidy step. Every multiple of the step inside it is a tick.
 */
export function speedAxis(values: readonly number[]): { lo: number; hi: number; ticks: number[] } {
	if (!values.length) return { lo: 0, hi: 20, ticks: [0, 10, 20] };
	const min = Math.min(...values);
	const max = Math.max(...values);
	const pad = Math.max(MIN_PAD_KMH, 0.1 * (max - min));
	const span = max - min + 2 * pad;
	const step = span <= 12 ? 2 : span <= 30 ? 5 : span <= 60 ? 10 : span <= 120 ? 20 : 50;
	const lo = Math.max(0, Math.floor((min - pad) / step) * step);
	const hi = Math.ceil((max + pad) / step) * step;
	const ticks: number[] = [];
	for (let v = lo; v <= hi; v += step) ticks.push(v);
	return { lo, hi, ticks };
}

export interface Quality {
	/** Samples behind the cell under the device (route-stats `n`). */
	n: number;
	/** Where the cell's numbers came from: its own hour, all hours, or the ring of neighbours. */
	tier: 'hour' | 'all-hours' | 'neighbours';
	hourUtc: number | null;
}

const lastHourUtc = (trail: FlyByState['trail']): number | null =>
	trail.length ? new Date(trail[trail.length - 1].t).getUTCHours() : null;

/**
 * The counterpart of the old box's "Points" and resolution label: the sample
 * count of the cell under the device and the tier that cell was read at.
 * `positions` and `cells` come in the same order (cellsFrom sorts by pos).
 * Null where nothing has history under the device.
 */
export function qualityAt(
	positions: readonly SpeedPositionRow[],
	cells: readonly Cell[],
	km: number,
	hourUtc: number | null
): Quality | null {
	const i = cellIndexAt(cells, km);
	if (i < 0) return null;
	const row = [...positions].sort((a, b) => a.pos - b.pos)[i];
	const tier = row.pooled ? 'neighbours' : cells[i].hour ? 'hour' : 'all-hours';
	return { n: cells[i].n, tier, hourUtc };
}

/** "2.4k · 14h UTC", "310 · nearby cells"; short, it shares a line with the delta. */
export function qualityLabel(q: Quality | null): string | null {
	if (!q) return null;
	const n =
		q.n >= 1e6
			? `${(q.n / 1e6).toFixed(1)}M`
			: q.n >= 1000
				? `${(q.n / 1000).toFixed(1)}k`
				: `${q.n}`;
	const where =
		q.tier === 'neighbours'
			? 'nearby cells'
			: q.tier === 'hour' && q.hourUtc !== null
				? `${String(q.hourUtc).padStart(2, '0')}h UTC`
				: 'all hours';
	return `${n} pts · ${where}`;
}

/** Spatial interpolation (neighbouring cells) is what the old label flagged in amber. */
export const qualityIsFallback = (q: Quality | null): boolean => q?.tier === 'neighbours';

export function routeStrip(
	state: Pick<
		FlyByState,
		'trail' | 'positionKm' | 'cumM' | 'predictedKmh' | 'predictionFromKm' | 'edges' | 'positions'
	>,
	cells: readonly Cell[]
): StripGeometry {
	const { fromKm, nowKm, toKm } = windowKm(state.positionKm);
	const band = bandPoints(cells, state.edges, fromKm, toKm);
	const own = ownPoints(state.trail, fromKm, nowKm);
	const predicted = predictedPoints(state, nowKm, toKm);
	const shown = [
		...band.flat().flatMap((p) => [p.p05, p.p50, p.p95]),
		...own.map((p) => p.kmh),
		...predicted.map((p) => p.kmh)
	];
	return {
		fromKm,
		nowKm,
		toKm,
		band,
		own,
		predicted,
		...speedAxis(shown),
		quality: qualityAt(state.positions, cells, nowKm, lastHourUtc(state.trail)),
		deltaS: deltaBehind(state.trail, cells, nowKm)
	};
}

/** "+4 s vs usual" (lost), "-2 s vs usual" (won), "as usual"; null when there is no delta. */
export function deltaLabel(deltaS: number | null): string | null {
	if (deltaS === null) return null;
	if (Math.abs(deltaS) < AS_USUAL_S) return 'as usual';
	const s = Math.round(deltaS);
	return `${s > 0 ? '+' : '-'}${Math.abs(s)} s vs usual`;
}
