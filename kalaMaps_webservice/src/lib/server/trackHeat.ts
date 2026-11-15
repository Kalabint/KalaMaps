/**
 * The Heatmap overlay (heatLayer.ts): the track heatmap pipeline (after Robb 2017,
 * "Building the Global Heatmap"), steps 1-3 server-side per tile; 4-5 run on
 * the client over the assembled view (lib/utils/heatColor.ts).
 *
 *   1. filter   an activity ends at a jump (faster than `maxKmh`) or at a gap: a
 *               step longer than `stepX` spacings off the track's cadence
 *               (`maxGapS`). The same rule at every tier, so a line loses detail
 *               on zoom-out but never vanishes (activities). Stopped points are dropped: once the time-averaged
 *               velocity over the window falls below the stop speed, following
 *               points are skipped until the track leaves the stop radius
 *   2. jitter   a normal offset against road-snapped GPS piling into one-pixel
 *               streets: 2 m in the method, 0 by default here, where nothing is
 *               snapped. The method draws it per activity; here it is per
 *               UTC day, because an activity's first kept fix changes with tier
 *               and viewport and the offset moved on every zoom
 *   3. raster   each activity is drawn as a PATH (Bresenham between consecutive
 *               fixes) into a per-pixel line count
 *   4. normalize  value = log(1 + count) / log(1 + the top count of the 5 x 5
 *               blocks around the tile), not the method's CDF (histogram
 *               equalization), which put most of the ramp between the few
 *               distinct low counts (heatColor.ts entriesFromHist)
 *   5. colour   256-entry colormap, zero heat transparent
 *
 * The raster is a window onto one global Web Mercator pixel grid, never finer
 * than z16 at 256 px tiles (lib/utils/heatGrid.ts), so a fix keeps its pixel across
 * views. The kernel is an addition (0 = as published).
 */
import { worldPx, type HeatGrid, type HeatSettings } from '$lib/utils/heatGrid';

/** One fix: t in epoch seconds. */
export interface Fix {
	t: number;
	lng: number;
	lat: number;
}

export interface HeatStats {
	activities: number;
	points: number;
	stopped: number;
}

const M_PER_DEG = 111_320;

function metres(a: Fix, b: Fix): number {
	const k = Math.cos(((a.lat + b.lat) / 2) * (Math.PI / 180));
	return Math.hypot((b.lng - a.lng) * k * M_PER_DEG, (b.lat - a.lat) * M_PER_DEG);
}

// ── 1. Filter ────────────────────────────────────────────────────────────────

/** Initial bearing a -> b, degrees (flat, fine at step scale). */
function heading(a: Fix, b: Fix): number {
	const k = Math.cos(((a.lat + b.lat) / 2) * (Math.PI / 180));
	return (Math.atan2((b.lng - a.lng) * k, b.lat - a.lat) * 180) / Math.PI;
}

const turn = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

/**
 * Does the motion carry straight across the step p[i-1] -> p[i] (d m, dt s)? The
 * steps before and after it agree on speed (x0.5..1.5) and heading (within 30
 * degrees), it lasts at most 5 min (a tunnel's silence is 151 s, a
 * ferry's longest 271 s) and spans at most bridgeM, which scales with the
 * zoom. A device standing on either side does not carry.
 */
function continues(p: Fix[], i: number, d: number, dt: number, bridgeM: number): boolean {
	if (i < 2 || i + 1 >= p.length || dt > 300 || d > bridgeM) return false;
	const [a, b, c, e] = [p[i - 2], p[i - 1], p[i], p[i + 1]];
	const v = d / dt;
	const vb = metres(a, b) / (b.t - a.t);
	const ve = metres(c, e) / (e.t - c.t);
	if (v < 0.5 * Math.min(vb, ve) || v > 1.5 * Math.max(vb, ve)) return false;
	const h = heading(b, c);
	return turn(h, heading(a, b)) <= 30 && turn(h, heading(c, e)) <= 30;
}

/**
 * The sparsest logger cadence, s: a ferry's and sparse OSM traces' 60 s.
 * Uncapped, an 8 h gap beside a step let it span 82 min: 50 km chords.
 */
const CADENCE_MAX_S = 60;

/**
 * A track's activities. Per step, the same at every tier: faster than maxKmh is a
 * jump and cuts; up to maxStepM (stepX spacings, about 4 px) is drawn whatever its
 * time gap, so further out larger gaps close; longer is drawn only at the track's
 * cadence, no longer in time than maxGapS or 3 x the shorter step beside it when
 * that is a logger's cadence (CADENCE_MAX_S), not a gap of its own.
 * Anything else is a gap and stays open, unless the motion carries straight across
 * (continues): a ferry's or a tunnel's silence, up to bridgeM. The old fixed limits (30 s + the spacing at 1 m/s, stepX
 * spacings) cut sparse loggers zoomed in and walks zoomed out: 24 % of 994 OSM
 * route pieces and 15 % of device-days vanished at some zoom.
 * A fix at the previous one's time is skipped, not a cut.
 */
function activities(
	pos: Fix[],
	maxGapS: number,
	maxKmh: number,
	maxStepM: number,
	bridgeM: number
): Fix[][] {
	const p: Fix[] = [];
	for (const f of pos) if (!p.length || f.t > p[p.length - 1].t) p.push(f);
	const out: Fix[][] = [];
	let cur: Fix[] = [];
	for (let i = 0; i < p.length; i++) {
		if (i > 0) {
			const dt = p[i].t - p[i - 1].t;
			const d = metres(p[i - 1], p[i]);
			// The track's cadence here: the shorter step beside this one, if any.
			const cadence = Math.min(
				i > 1 ? p[i - 1].t - p[i - 2].t : Infinity,
				i + 1 < p.length ? p[i + 1].t - p[i].t : Infinity
			);
			const allowedS = cadence <= CADENCE_MAX_S ? Math.max(maxGapS, 3 * cadence) : maxGapS;
			if (
				(d / dt) * 3.6 > maxKmh ||
				(d > maxStepM && dt > allowedS && !continues(p, i, d, dt, bridgeM))
			) {
				if (cur.length > 1) out.push(cur);
				cur = [];
			}
		}
		cur.push(p[i]);
	}
	if (cur.length > 1) out.push(cur);
	return out;
}

/**
 * The stop filter: when the time-averaged velocity over the trailing
 * window drops below vMin, the point becomes the stop point and every later
 * point within radius r of it is dropped.
 */
function dropStops(a: Fix[], vMin: number, winS: number, r: number): Fix[] {
	const out: Fix[] = [];
	let anchor: Fix | null = null;
	let j = 0;
	for (let i = 0; i < a.length; i++) {
		const p = a[i];
		if (anchor) {
			if (metres(anchor, p) <= r) continue;
			anchor = null;
		}
		while (p.t - a[j].t > winS) j++;
		const span = p.t - a[j].t;
		if (i > j && span >= winS / 2 && metres(a[j], p) / span < vMin) anchor = p;
		out.push(p);
	}
	return out;
}

// ── 2. Jitter ────────────────────────────────────────────────────────────────

function mulberry32(seed: number): () => number {
	let t = seed >>> 0;
	return () => {
		t = (t + 0x6d2b79f5) >>> 0;
		let x = Math.imul(t ^ (t >>> 15), 1 | t);
		x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
		return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
	};
}

function gaussPair(rnd: () => number): [number, number] {
	const u = Math.max(rnd(), 1e-12);
	const v = rnd();
	const m = Math.sqrt(-2 * Math.log(u));
	return [m * Math.cos(2 * Math.PI * v), m * Math.sin(2 * Math.PI * v)];
}

// ── 3. Raster ────────────────────────────────────────────────────────────────

/** The clipped segment's ends, x0 y0 x1 y1: written by clip(), read right after. */
const SEG = new Float64Array(4);
let T0 = 0;
let T1 = 1;

/** One Liang-Barsky edge test; narrows [T0, T1], false when the segment is outside. */
function edge(p: number, q: number): boolean {
	if (p === 0) return q >= 0;
	const t = q / p;
	if (p < 0) {
		if (t > T1) return false;
		if (t > T0) T0 = t;
	} else {
		if (t < T0) return false;
		if (t < T1) T1 = t;
	}
	return true;
}

/**
 * Liang-Barsky clip of a segment to [0, w) x [0, h), into SEG: 0 when outside,
 * 1 inside, 2 inside with the end cut. No allocation: it runs once per segment.
 */
function clip(x0: number, y0: number, x1: number, y1: number, w: number, h: number): 0 | 1 | 2 {
	const dx = x1 - x0;
	const dy = y1 - y0;
	T0 = 0;
	T1 = 1;
	if (!edge(-dx, x0) || !edge(dx, w - 1e-6 - x0) || !edge(-dy, y0) || !edge(dy, h - 1e-6 - y0)) {
		return 0;
	}
	// t * dx can land an ulp outside the window, which would floor to a neighbouring row.
	SEG[0] = Math.min(Math.max(x0 + T0 * dx, 0), w - 1e-6);
	SEG[1] = Math.min(Math.max(y0 + T0 * dy, 0), h - 1e-6);
	SEG[2] = Math.min(Math.max(x0 + T1 * dx, 0), w - 1e-6);
	SEG[3] = Math.min(Math.max(y0 + T1 * dy, 0), h - 1e-6);
	return T1 < 1 ? 2 : 1;
}

/**
 * Bresenham, +1 per pixel up to 65535; the end pixel is left to the next segment. Pixel i
 * covers [i, i+1), so coordinates floor.
 */
function line(
	c: Uint16Array,
	w: number,
	x0: number,
	y0: number,
	x1: number,
	y1: number,
	last: boolean
): void {
	let x = Math.floor(x0);
	let y = Math.floor(y0);
	const xe = Math.floor(x1);
	const ye = Math.floor(y1);
	const dx = Math.abs(xe - x);
	const dy = -Math.abs(ye - y);
	const sx = x < xe ? 1 : -1;
	const sy = y < ye ? 1 : -1;
	let err = dx + dy;
	for (;;) {
		if (x === xe && y === ye) {
			if (last && c[y * w + x] !== 65535) c[y * w + x]++;
			return;
		}
		// Saturating: a uint16 would wrap past 65535.
		if (c[y * w + x] !== 65535) c[y * w + x]++;
		const e2 = 2 * err;
		if (e2 >= dy) {
			err += dy;
			x += sx;
		}
		if (e2 <= dx) {
			err += dx;
			y += sy;
		}
	}
}

// ── Pipeline ─────────────────────────────────────────────────────────────────

/**
 * Line counts for one grid window (a tile). tracks: each device's fixes in time
 * order, read with enough margin that every segment crossing the window has
 * both ends; servedM: the tier spacing they were read at, which scales the
 * size a gap is bridged at. Each segment is clipped to the window, so neighbouring tiles
 * draw the same global pixels without overlap.
 */
export function renderCounts(
	tracks: Fix[][],
	g: HeatGrid,
	s: HeatSettings,
	servedM: number
): { counts: Uint16Array; stats: HeatStats } {
	const world = worldPx(g.zr);
	const { w, h } = g;
	const acc = new Uint16Array(w * h);
	let nAct = 0;
	let nPts = 0;
	let nStop = 0;

	// 2. One offset per UTC day, so it does not change with tier or viewport. Fixes are
	// in time order, so the day changes rarely: the last one is kept beside the map.
	const offsets = new Map<number, [number, number]>();
	let day = NaN;
	let jx = 0;
	let jy = 0;

	for (const pos of tracks) {
		const acts = activities(pos, s.maxGapS, s.maxKmh, maxStepM(s, servedM), bridgeM(s, servedM));
		for (const act of acts) {
			const kept = dropStops(act, s.stopMs, s.stopWinS, s.stopR);
			nStop += act.length - kept.length;
			if (kept.length < 2) continue;
			nAct++;
			nPts += kept.length;
			let px = 0;
			let py = 0;
			for (let i = 0; i < kept.length; i++) {
				const k = kept[i];
				const d = Math.floor(k.t / 86_400);
				if (d !== day) {
					let o = offsets.get(d);
					if (!o) offsets.set(d, (o = gaussPair(mulberry32(d))));
					day = d;
					jx = o[0];
					jy = o[1];
				}
				// merc() inline (heatGrid.ts), without a tuple per fix.
				const lng = k.lng + (jx * s.jitterM) / (M_PER_DEG * Math.cos((k.lat * Math.PI) / 180));
				const sn = Math.sin(((k.lat + (jy * s.jitterM) / M_PER_DEG) * Math.PI) / 180);
				const cx = ((lng + 180) / 360) * world - g.x0;
				const cy = (0.5 - Math.log((1 + sn) / (1 - sn)) / (4 * Math.PI)) * world - g.y0;
				if (i > 0) {
					const cut = clip(px, py, cx, cy, w, h);
					// A segment cut at the window edge has no next segment here to draw its end pixel.
					if (cut) line(acc, w, SEG[0], SEG[1], SEG[2], SEG[3], cut === 2 || i === kept.length - 1);
				}
				px = cx;
				py = cy;
			}
		}
	}

	return { counts: acc, stats: { activities: nAct, points: nPts, stopped: nStop } };
}

/** The spacing floor of the step limit, m: one raw ~1 Hz second at 250 km/h (HeatSettings.stepX). */
const STEP_FLOOR_M = 250 / 3.6;

/** The longest step `activities` keeps whatever its time gap, m. */
export function maxStepM(s: HeatSettings, servedM: number): number {
	return s.stepX * Math.max(servedM, STEP_FLOOR_M);
}

/**
 * The longest silence `continues` closes, m: 4 x maxStepM (about 16 px), so it grows
 * on zoom-out and shrinks on zoom-in. Fixed in metres it drew chords across curved
 * lines: at 20 km 520 of them over 1,436 km at z11 around Zurich, at 4 km still some
 * at z13.
 */
export function bridgeM(s: HeatSettings, servedM: number): number {
	return 4 * maxStepM(s, servedM);
}
