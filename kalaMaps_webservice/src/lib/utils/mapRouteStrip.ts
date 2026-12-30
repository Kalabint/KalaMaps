/**
 * The numbers behind the route strip of the map and Replay: one small chart of
 * the 500 m behind and the 1 km ahead of a car, read from a fly-by state. Nothing here fetches or
 * draws; the component only turns these km/km/h points into pixels.
 */
import { ageParts } from '$lib/utils/settingsPage';
import type { FlyByState } from '$lib/utils/flybyCorridor';
import type { SpeedPositionRow } from '$lib/components/insights/routeChart';
import {
	cellIndexAt,
	MIN_PIECE_COVER,
	timeAtKm,
	usualOver,
	valueAtCdf,
	type Cell
} from '$lib/utils/liveDelta';

/** One way on from the strip. */
export interface StripLink {
	href: string;
	name: string;
	icon: string;
}

/** Route shown behind the device, km. */
export const BACK_KM = 0.5;
/** Route shown ahead of the device, km. */
export const AHEAD_KM = 1;
/** Time-of-day slice of the history: the newest fix's UTC hour, all hours where a cell is too thin. */
export const stripStats = (fix: { t: number }) => ({
	hour: new Date(fix.t).getUTCHours(),
	hour_fallback: true
});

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
	/** The speed axis, km/h: zoomed to the values shown (speedAxis). */
	lo: number;
	hi: number;
	/** How well the history under the device stands; null where there is none. */
	quality: Quality | null;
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

/** Padding around the shown values, at least this many km/h: a flat line still gets a visible span. */
const MIN_PAD_KMH = 3;

/**
 * The speed axis zoomed to the values shown: their span plus a little padding,
 * rounded out to a tidy step.
 */
export function speedAxis(values: readonly number[]): { lo: number; hi: number } {
	if (!values.length) return { lo: 0, hi: 20 };
	const min = Math.min(...values);
	const max = Math.max(...values);
	const pad = Math.max(MIN_PAD_KMH, 0.1 * (max - min));
	const span = max - min + 2 * pad;
	const step = span <= 12 ? 2 : span <= 30 ? 5 : span <= 60 ? 10 : span <= 120 ? 20 : 50;
	const lo = Math.max(0, Math.floor((min - pad) / step) * step);
	const hi = Math.ceil((max + pad) / step) * step;
	return { lo, hi };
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
 * The sample count of the cell under the device and the tier that cell was read
 * at.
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

/** "2.4k pts · 14h UTC", "310 pts · nearby cells"; the dot's tooltip. */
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

/** Read from neighbouring cells (spatial interpolation): the label says so in amber. */
export const qualityIsFallback = (q: Quality | null): boolean => q?.tier === 'neighbours';

export function routeStrip(
	state: Pick<FlyByState, 'trail' | 'positionKm' | 'edges' | 'positions'>,
	cells: readonly Cell[]
): StripGeometry {
	const { fromKm, nowKm, toKm } = windowKm(state.positionKm);
	const band = bandPoints(cells, state.edges, fromKm, toKm);
	const own = ownPoints(state.trail, fromKm, nowKm);
	const shown = [...band.flat().flatMap((p) => [p.p05, p.p50, p.p95]), ...own.map((p) => p.kmh)];
	return {
		fromKm,
		nowKm,
		toKm,
		band,
		own,
		...speedAxis(shown),
		quality: qualityAt(state.positions, cells, nowKm, lastHourUtc(state.trail))
	};
}

/**
 * "45 s" under a minute, then minutes: "1 min", "2.5 min" (halves), whole from
 * 10 min on. Rounded before the unit is picked, so 59.6 s reads "1 min".
 */
export function formatDuration(seconds: number): string {
	const s = Math.round(Math.max(0, seconds));
	if (s < 60) return `${s} s`;
	const m = s / 60;
	const r = m < 10 ? Math.round(m * 2) / 2 : Math.round(m);
	return `${r} min`;
}

/** "500 m" under a km (to 10 m), "1 km", "1.5 km". */
export function formatDistance(km: number): string {
	if (km < 1) return `${Math.round(km * 100) * 10} m`;
	return `${Math.round(km * 10) / 10} km`;
}

/** A trail shorter than this leaves the back label empty, km. */
const MIN_BACK_LABEL_KM = 0.05;

export interface EndLabels {
	left: string | null;
	right: string;
}

/**
 * The strip's two end captions, each as distance and time. Right: the window's
 * distance ahead and the usual time over it, priced on the part of it history
 * covers and scaled to the whole, as Live delta prices an open piece; below
 * MIN_PIECE_COVER the time is left out. Left: the distance the trail covers
 * behind (up to BACK_KM) and how long ago the device was there; never a time
 * the trail cannot give, and no time while `standing`, which would only grow.
 */
export function endLabels(
	trail: FlyByState['trail'],
	cells: readonly Cell[],
	nowKm: number,
	standing = false
): EndLabels {
	const usual = usualOver(cells, nowKm, nowKm + AHEAD_KM);
	const usualS =
		usual.coveredKm >= AHEAD_KM * MIN_PIECE_COVER && usual.coveredKm > 0
			? (usual.s / usual.coveredKm) * AHEAD_KM
			: null;
	const right =
		usualS === null
			? formatDistance(AHEAD_KM)
			: `${formatDistance(AHEAD_KM)} · ${formatDuration(usualS)}`;

	let left: string | null = null;
	if (trail.length) {
		const from = Math.max(nowKm - BACK_KM, trail[0].km);
		const len = nowKm - from;
		if (len >= MIN_BACK_LABEL_KM) {
			const t0 = timeAtKm(trail, from);
			const ago = t0 === null ? null : (trail[trail.length - 1].t - t0) / 1000;
			left =
				!standing && ago !== null && ago > 0
					? `${formatDistance(len)} · ${formatDuration(ago)} ago`
					: formatDistance(len);
		}
	}
	return { left, right };
}

/** Under this many seconds the feed counts as live and nothing is shown. */
export const LAG_SHOW_S = 5;

/**
 * The strip's state at the followed vehicle, which is drawn behind its newest fix:
 * the trail up to `ts`, ending there, and the axis at that point.
 */
export function stripAt<S extends Pick<FlyByState, 'trail' | 'positionKm' | 'speedKmh'>>(
	state: S,
	ts: number
): S {
	const { trail } = state;
	let lo = 0;
	let hi = trail.length;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (trail[mid].t <= ts) lo = mid + 1;
		else hi = mid;
	}
	const a = trail[lo - 1];
	const b = trail[lo];
	// Past the newest held fix, or before the first: as it is.
	if (!a || !b) return state;
	const f = (ts - a.t) / (b.t - a.t);
	const at = {
		km: a.km + f * (b.km - a.km),
		kmh: a.kmh + f * (b.kmh - a.kmh),
		t: ts,
		lon: a.lon + f * (b.lon - a.lon),
		lat: a.lat + f * (b.lat - a.lat)
	};
	return { ...state, trail: [...trail.slice(0, lo), at], positionKm: at.km, speedKmh: at.kmh };
}

/** Seconds from the newest fix to the wall clock; 0 when the clock is behind the fix; null without a fix. */
export function lagSeconds(trail: FlyByState['trail'], nowMs: number): number | null {
	if (!trail.length) return null;
	return Math.max(0, (nowMs - trail[trail.length - 1].t) / 1000);
}

/** "12 s old", "2 min old", "5 h old", "398 d old"; null while the feed is live. */
export function lagLabel(lagS: number | null): string | null {
	if (lagS === null || lagS < LAG_SHOW_S) return null;
	// Seconds run on to 90: "1 min" would hide half of it.
	if (lagS <= 90) return `${Math.round(lagS)} s old`;
	const [n, unit] = ageParts(lagS);
	return `${n} ${unit === 'm' ? 'min' : unit} old`;
}

/**
 * How far the device has probably gone since its newest fix: speed times lag,
 * capped at the window's end. Zero while the feed is live.
 */
export function gapKm(lagS: number | null, kmh: number): number {
	if (lagS === null || lagS < LAG_SHOW_S || !(kmh > 0)) return 0;
	return Math.min(AHEAD_KM, (kmh * lagS) / 3600);
}

/** Whether the event comes from inside a link of the card, which handles it itself. */
export function fromLink(e: Event): boolean {
	const target = e.target;
	return target instanceof Element && target.closest('a') !== null;
}
