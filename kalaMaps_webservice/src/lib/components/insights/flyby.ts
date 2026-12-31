// Pure transforms for the fly-by: the same corridor route-analysis draws whole,
// prepared so a window of it can be drawn per frame. No DOM here except the strip
// bake, which needs a canvas to hand back; the maths is testable without one.
//
// Resolution is fixed in metres per column here, not capped at a column count as
// in buildSpeedGrid: a window zoomed to 1 km needs columns finer than the whole
// route divided by MAX_COLUMNS. Bucket masses, unit-max normalization and the
// nearest-position mapping (−1 for a gap) come from routeChart unchanged.

import {
	GAP_FACTOR,
	gaussianSmoothMasked,
	mapColumnsToPositions,
	normalizeToUnitMax,
	speedBucketMasses,
	type Grid,
	type SpeedPositionRow
} from './routeChart';
import { turboColor } from '$lib/utils/colormap';

/** Metres of route per grid column. res-12 cells are ~19 m across. */
export const DEFAULT_COL_M = 20;
/** fuposta's SPEED_EDGES (bp_route_stats.py): 2 km/h buckets, 0-190. */
export const SPEED_EDGES: number[] = Array.from({ length: 96 }, (_, k) => k * 2);
/** Share of a column's peak bucket that counts as traffic when cropping the axis. */
export const OCCUPIED_MASS = 0.02;
/** Guard against a pathological route/resolution pair building a huge canvas. */
export const MAX_STRIP_COLUMNS = 20000;
/** Where `now` sits across a followed window. 0.5 = the middle. */
export const ANCHOR = 0.5;
/** Width of a followed window until it is zoomed, km. */
export const FOLLOW_SPAN_KM = 4;
/** Narrowest window a zoom reaches, km. */
export const MIN_SPAN_KM = 0.2;
/** A wheel pixel scales the window by exp(WHEEL_ZOOM). */
export const WHEEL_ZOOM = 0.0015;
/** Steps of the km axis, and how far apart its labels stay at least. */
export const TICK_STEPS_KM = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500];
export const TICK_MIN_PX = 44;

/** A followed span scaled by `f` (<1 zooms in), no wider than the route. */
export function zoomedSpan(spanKm: number, f: number, routeKm: number): number {
	return Math.max(MIN_SPAN_KM, Math.min(routeKm, spanKm * f));
}

export interface ColumnStats {
	/** Speed at the 10th/50th/90th percentile of the column's distribution, km/h. */
	p10: Float32Array;
	p50: Float32Array;
	p90: Float32Array;
	/** Fixes behind the column's distribution; 0 = no history, drawn as a gap. */
	n: Int32Array;
	/** The position's speed CDF behind each column (shared by the columns of one position); null = gap. */
	cdf: (number[] | null)[];
}

export interface Corridor {
	grid: Grid;
	stats: ColumnStats;
	colM: number;
	routeKm: number;
	/**
	 * Axis km of column 0; absent = 0. The live corridor sits on the feed's distance
	 * axis, so its columns start wherever the trail does.
	 */
	originKm?: number;
	/** Top of the speed axis this grid's rows span, km/h. */
	topKmh: number;
	/** Speed edges the column CDFs are sampled at, km/h. */
	edges?: number[];
}

export function columnCountAt(routeKm: number, colM: number): number {
	return Math.max(1, Math.min(MAX_STRIP_COLUMNS, Math.round((routeKm * 1000) / colM)));
}

/** Speed at quantile q of a monotone CDF sampled at `edges`, by linear interpolation. */
export function speedAtQuantile(cdf: number[], edges: number[], q: number): number {
	const last = cdf[cdf.length - 1];
	if (!(last > 0)) return 0;
	const target = q * last;
	for (let k = 1; k < cdf.length; k++) {
		if (cdf[k] >= target) {
			const span = cdf[k] - cdf[k - 1];
			const f = span > 0 ? (target - cdf[k - 1]) / span : 0;
			return edges[k - 1] + (edges[k] - edges[k - 1]) * f;
		}
	}
	return edges[edges.length - 1];
}

/** Share of a CDF's mass below `v` km/h, 0..1, linear inside the bucket; null for an empty CDF. */
export function shareBelow(cdf: number[], edges: number[], v: number): number | null {
	const last = cdf[cdf.length - 1];
	if (!(last > 0)) return null;
	if (v <= edges[0]) return 0;
	for (let k = 1; k < edges.length; k++) {
		if (v <= edges[k]) {
			const f = (v - edges[k - 1]) / (edges[k] - edges[k - 1]);
			return (cdf[k - 1] + (cdf[k] - cdf[k - 1]) * f) / last;
		}
	}
	return 1;
}

/**
 * The speed bucket holding `v` and what the CDF says about it: the bucket's
 * edges, its share of the mass and the share below it. Null off the edges or
 * for an empty CDF.
 */
export function bucketAt(
	cdf: number[],
	edges: number[],
	v: number
): { lo: number; hi: number; share: number; below: number } | null {
	const last = cdf[cdf.length - 1];
	if (!(last > 0) || v < edges[0]) return null;
	for (let k = 1; k < edges.length; k++)
		if (v < edges[k])
			return {
				lo: edges[k - 1],
				hi: edges[k],
				share: (cdf[k] - cdf[k - 1]) / last,
				below: cdf[k - 1] / last
			};
	return null;
}

/**
 * mode=speed response → a corridor at a fixed metres-per-column resolution.
 *
 * Rows are cropped to the top of the traffic: the higher of p99.5 of the per-column
 * p90 and the highest bucket any column fills to OCCUPIED_MASS of its peak, floored
 * by `floorKmh` so the device's own fastest moment stays on the axis.
 */
export function buildCorridor(
	positions: SpeedPositionRow[],
	edges: number[],
	routeKm: number,
	colM: number = DEFAULT_COL_M,
	floorKmh = 0
): Corridor {
	const nCols = columnCountAt(routeKm, colM);
	const nRowsFull = edges.length - 1;
	const cumKm = positions.map((p) => p.cum_km);
	const maxGapKm = (routeKm / nCols) * GAP_FACTOR;
	const colToPos = mapColumnsToPositions(cumKm, routeKm, nCols, maxGapKm);

	const stats: ColumnStats = {
		p10: new Float32Array(nCols),
		p50: new Float32Array(nCols),
		p90: new Float32Array(nCols),
		n: new Int32Array(nCols),
		cdf: new Array<number[] | null>(nCols).fill(null)
	};
	const masses = new Map<number, Float64Array>();
	const quants = new Map<number, [number, number, number]>();
	for (let c = 0; c < nCols; c++) {
		const p = colToPos[c];
		if (p < 0) continue;
		if (!masses.has(p)) {
			masses.set(p, normalizeToUnitMax(speedBucketMasses(positions[p].cdf, edges)));
			quants.set(p, [
				speedAtQuantile(positions[p].cdf, edges, 0.1),
				speedAtQuantile(positions[p].cdf, edges, 0.5),
				speedAtQuantile(positions[p].cdf, edges, 0.9)
			]);
		}
		const q = quants.get(p)!;
		stats.p10[c] = q[0];
		stats.p50[c] = q[1];
		stats.p90[c] = q[2];
		stats.n[c] = positions[p].n;
		stats.cdf[c] = positions[p].cdf;
	}

	let hi = floorKmh;
	const seen: number[] = [];
	for (let c = 0; c < nCols; c++) if (stats.p90[c] > 0) seen.push(stats.p90[c]);
	if (seen.length) {
		seen.sort((a, b) => a - b);
		hi = Math.max(hi, seen[Math.min(seen.length - 1, Math.floor(seen.length * 0.995))]);
	}
	for (const col of masses.values())
		for (let r = col.length - 1; r >= 0; r--)
			if (col[r] >= OCCUPIED_MASS) {
				hi = Math.max(hi, edges[r + 1]);
				break;
			}
	// The axis stops at the smallest edge at or above the traffic top, so the last
	// row is the bucket that target falls inside and not the one after it.
	const target = hi * 1.06;
	let topRow = nRowsFull - 1;
	for (let k = 1; k < edges.length; k++) {
		if (edges[k] >= target) {
			topRow = Math.min(nRowsFull - 1, k - 1);
			break;
		}
	}
	topRow = Math.max(3, topRow);
	const nRows = topRow + 1;

	const values = new Float32Array(nRows * nCols);
	for (let c = 0; c < nCols; c++) {
		const p = colToPos[c];
		if (p < 0) continue;
		const col = masses.get(p)!;
		for (let r = 0; r < nRows; r++) values[r * nCols + c] = col[r];
	}

	return {
		grid: { values, nCols, nRows },
		stats,
		// The width the columns really have: past MAX_STRIP_COLUMNS they are wider
		// than asked, and every km -> column lookup reads this.
		colM: (routeKm * 1000) / nCols,
		routeKm,
		topKmh: edges[Math.min(topRow + 1, edges.length - 1)],
		edges
	};
}

// Turbo starts near black: opaque, a rare speed makes a hard dark fringe on the
// bright ground, and a thinly driven stretch a black block.
const BRIGHT_FAINTEST_ALPHA = 0.2;
const BRIGHT_FULL_FROM = 0.15;

/** A cell's alpha (0 to 255) by its value; an empty one is clear. */
export function heatAlpha(v: number, bright: boolean): number {
	if (!(v > 0)) return 0;
	if (!bright) return 255;
	const rise = ((1 - BRIGHT_FAINTEST_ALPHA) * v) / BRIGHT_FULL_FROM;
	return Math.round(255 * Math.min(1, BRIGHT_FAINTEST_ALPHA + rise));
}

/**
 * Grid → an offscreen strip, turbo applied once. A frame is then one drawImage
 * of a source rect rather than per-frame ImageData work, which is what keeps the
 * fly-by smooth while the window eases.
 *
 * Takes a Grid rather than a Corridor so the fold mode, which has no speed
 * statistics to carry, bakes through the same function. route-analysis used to
 * inline this same loop.
 *
 * Row 0 of the grid is 0 km/h and row 0 of the image is the top, so the rows are
 * emitted upside down. Empty columns stay transparent, so the panel shows through and
 * a corridor with no history stays a hole.
 */
export function bakeStrip(grid: Grid, bright: boolean): HTMLCanvasElement {
	const { values, nCols, nRows } = grid;
	const canvas = document.createElement('canvas');
	canvas.width = nCols;
	canvas.height = nRows;
	const ctx = canvas.getContext('2d');
	if (!ctx) return canvas;
	const img = ctx.createImageData(nCols, nRows);
	for (let r = 0; r < nRows; r++) {
		const py = nRows - 1 - r;
		for (let c = 0; c < nCols; c++) {
			const v = values[r * nCols + c];
			const o = (py * nCols + c) * 4;
			if (v > 0) {
				const [cr, cg, cb] = turboColor(v);
				img.data[o] = cr;
				img.data[o + 1] = cg;
				img.data[o + 2] = cb;
				img.data[o + 3] = heatAlpha(v, bright);
			}
		}
	}
	ctx.putImageData(img, 0, 0);
	return canvas;
}

/**
 * The speed heat of a corridor, one rule for every chart that shows it: smoothed
 * by half a speed bucket and one column, then baked. drawStripWindow draws it,
 * with 0 km/h at the plot's foot and `topKmh` at its head.
 */
export function speedStrip(corridor: Corridor, bright: boolean, smooth = true): HTMLCanvasElement {
	const grid = smooth ? gaussianSmoothMasked(corridor.grid, 0.5, 1.0) : corridor.grid;
	return bakeStrip(grid, bright);
}

/**
 * The window [k0, k1] of a strip drawn into a plot: `colKm` per source column,
 * km counted from the strip's first. Columns sit on a fixed km lattice, so a
 * sliding or panned window must not resample them at a new phase each frame.
 * Magnified, whole source columns are drawn at their own km edges; minified, the
 * window's start is read at a whole-pixel step of km.
 */
export function drawStripWindow(
	ctx: CanvasRenderingContext2D,
	strip: HTMLCanvasElement,
	{ nCols, nRows }: { nCols: number; nRows: number },
	colKm: number,
	[k0, k1]: [number, number],
	[px, py, pw, ph]: [number, number, number, number]
): void {
	const span = k1 - k0 || 1;
	const X = (km: number) => px + ((km - k0) / span) * pw;
	const pxPerCol = pw / (span / colKm);
	let s0: number;
	let s1: number;
	if (pxPerCol >= 1) {
		s0 = Math.max(0, Math.floor(k0 / colKm));
		s1 = Math.min(nCols, Math.ceil(k1 / colKm));
	} else {
		const kmPerPx = span / pw;
		const q0 = Math.round(k0 / kmPerPx) * kmPerPx;
		s0 = Math.max(0, q0 / colKm);
		s1 = Math.min(nCols, (q0 + span) / colKm);
	}
	if (!(s1 > s0)) return;
	ctx.save();
	ctx.beginPath();
	ctx.rect(px, py, pw, ph);
	ctx.clip();
	ctx.imageSmoothingEnabled = pxPerCol < 1 || ph < nRows;
	const x0 = X(s0 * colKm);
	ctx.drawImage(strip, s0, 0, s1 - s0, nRows, x0, py, X(s1 * colKm) - x0, ph);
	ctx.restore();
}

/**
 * Columns of a fold's grid: as fine as the speed corridor, so a zoom has
 * something to show, but no finer than the positions lie apart.
 */
export function foldColumns(cumKm: number[], routeKm: number): number {
	const steps = cumKm
		.slice(1)
		.map((km, i) => km - cumKm[i])
		.sort((a, b) => a - b);
	const spacingM = (steps.length ? steps[steps.length >> 1] : routeKm) * 1000;
	return columnCountAt(routeKm, Math.max(DEFAULT_COL_M, spacingM));
}

export interface Section {
	/** Column range, half-open. */
	c0: number;
	c1: number;
	km0: number;
	km1: number;
	/** Fastest smoothed p50 inside the section, km/h. */
	vmax: number;
	kind: 'fast' | 'mid' | 'slow';
}

export interface SectionOptions {
	slowKmh?: number;
	minSlowM?: number;
	minSectionM?: number;
	smoothM?: number;
}

/**
 * Sections from the corridor's own history: the spans between its slowdowns.
 *
 * With a planned route these are OSRM's steps, turn to turn. Without one there is
 * no step list, and the corridor still has structure: stations, junctions and
 * stops show up as runs where the historical p50 drops. Derived from history and
 * not from the run in progress, so a late journey does not move its own sections.
 *
 * NO HISTORY IS NOT SLOW. Columns with n = 0 carry no distribution, so their p50
 * reads 0; counting those as slow turns a GPS-less tunnel into a station. They are
 * excluded from the smoothing window and from the threshold, leaving the hole to
 * be drawn as a hole.
 */
export function sectionsFromProfile(
	p50: ArrayLike<number>,
	n: ArrayLike<number>,
	colM: number,
	opts: SectionOptions = {}
): Section[] {
	const slowKmh = opts.slowKmh ?? 35;
	const minSlowM = opts.minSlowM ?? 120;
	const minSectionM = opts.minSectionM ?? 900;
	const smoothM = opts.smoothM ?? 200;
	const len = p50.length;
	if (len === 0) return [];

	const half = Math.max(1, Math.round(smoothM / colM / 2));
	const sm = new Float64Array(len);
	const known = new Float64Array(len);
	for (let i = 0; i < len; i++) {
		let sum = 0;
		let cnt = 0;
		for (let j = Math.max(0, i - half); j <= Math.min(len - 1, i + half); j++) {
			if (n[j] > 0) {
				sum += p50[j];
				cnt++;
			}
		}
		sm[i] = cnt > 0 ? sum / cnt : 0;
		known[i] = cnt;
	}

	const bounds: number[] = [0];
	for (let i = 0; i < len; ) {
		if (known[i] > 0 && sm[i] < slowKmh) {
			let j = i;
			while (j < len && known[j] > 0 && sm[j] < slowKmh) j++;
			if ((j - i) * colM >= minSlowM) bounds.push(Math.floor((i + j) / 2));
			i = j;
		} else i++;
	}
	bounds.push(len);

	const kept = [bounds[0]];
	for (let k = 1; k < bounds.length; k++) {
		const b = bounds[k];
		if ((b - kept[kept.length - 1]) * colM >= minSectionM || k === bounds.length - 1) kept.push(b);
	}

	const out: Section[] = [];
	for (let k = 0; k + 1 < kept.length; k++) {
		const c0 = kept[k];
		const c1 = kept[k + 1];
		if (c1 <= c0) continue;
		let vmax = 0;
		for (let i = c0; i < c1; i++) if (sm[i] > vmax) vmax = sm[i];
		out.push({
			c0,
			c1,
			km0: (c0 * colM) / 1000,
			km1: (c1 * colM) / 1000,
			vmax: Math.round(vmax),
			kind: vmax >= 90 ? 'fast' : vmax >= 45 ? 'mid' : 'slow'
		});
	}
	return out;
}

export function sectionAtKm(sections: Section[], km: number): Section | null {
	if (!sections.length) return null;
	for (const s of sections) if (km >= s.km0 && km < s.km1) return s;
	return km < sections[0].km0 ? sections[0] : sections[sections.length - 1];
}

/**
 * A span of `spanKm` holding `km` at `anchor`, kept inside the corridor.
 *
 * The corridor is short at the start of a journey and again after a stop (it is
 * the trail plus one prediction horizon), so an unclamped span spends most of the
 * canvas on nothing. Shorter than the span, the whole corridor is the window.
 */
function slide(km: number, spanKm: number, anchor: number, routeKm: number): [number, number] {
	if (routeKm <= spanKm) return [0, routeKm];
	let k0 = km - spanKm * anchor;
	if (k0 < 0) k0 = 0;
	if (k0 + spanKm > routeKm) k0 = routeKm - spanKm;
	return [k0, k0 + spanKm];
}

/**
 * The window the fly-by draws, in km along the corridor.
 *
 * `follow` pins the device at `anchor` and moves the corridor underneath it,
 * which is the whole point of a fly-by: what scrolls is the road, not the marker.
 * It deliberately does NOT clamp to the corridor. Live the corridor ends about
 * one prediction horizon ahead of the device, so a clamp would push the marker
 * off its anchor for most of a journey and the view would ratchet between the
 * pinned and the clamped case; running past the end draws blank instead, which is
 * the honest picture of having no prediction there. `section` sizes the window to
 * the section being travelled, and when that section is longer than `maxSpanKm`
 * it scrolls inside it and clamps at the boundaries with a peek, so the stop
 * being braked for appears before it is reached but the section still reads as
 * the unit.
 */
export function windowFor(
	km: number,
	mode: 'follow' | 'section' | 'whole',
	sections: Section[],
	routeKm: number,
	spanKm = 4,
	anchor = 0.5,
	maxSpanKm = 6
): [number, number] {
	if (mode === 'whole') return [0, routeKm];
	if (mode === 'follow') return [km - spanKm * anchor, km + spanKm * (1 - anchor)];
	const s = sectionAtKm(sections, km);
	if (!s) return slide(km, spanKm, anchor, routeKm);
	const len = s.km1 - s.km0;
	if (len <= maxSpanKm) {
		const pad = Math.max(0.05 * len, 0.08);
		return [s.km0 - pad, s.km1 + pad];
	}
	const span = maxSpanKm;
	const peek = span * 0.18;
	let k0 = km - span * anchor;
	let k1 = k0 + span;
	if (k0 < s.km0 - peek) {
		k0 = s.km0 - peek;
		k1 = k0 + span;
	}
	if (k1 > s.km1 + peek) {
		k1 = s.km1 + peek;
		k0 = k1 - span;
	}
	return [k0, k1];
}
