/**
 * /statistics/heat: the track heatmap pipeline (after Robb 2017,
 * "Building the Global Heatmap"), steps 1-3 server-side per tile; 4-5 run on
 * the client over the assembled view (lib/utils/heatColor.ts).
 *
 *   1. filter   an activity ends where the step gap exceeds `maxGapS`, the
 *               implied speed exceeds `maxKmh` (the H3 move gate, 30 s /
 *               250 km/h, ingestor.sql:43), or the step exceeds `stepX`
 *               spacings. Stopped points are dropped: once the time-averaged
 *               velocity over the window falls below the stop speed, following
 *               points are skipped until the track leaves the stop radius
 *   2. jitter   a 2 m normal offset against road-snapped GPS piling into
 *               one-pixel streets. The method draws it per activity; here it is per
 *               UTC day, because an activity's first kept fix changes with tier
 *               and viewport and the offset moved on every zoom
 *   3. raster   each activity is drawn as a PATH (Bresenham between consecutive
 *               fixes) into a per-pixel line count
 *   4. normalize  value = CDF of the nonzero counts (histogram equalization),
 *               mid-rank so ties at very low heat do not quantize to zero. Exact
 *               CDF, so the method's biased sampling is not needed. The neighbourhood
 *               is the viewport, the scale they chose 5 tiles for
 *   5. colour   256-entry colormap, zero heat transparent
 *
 * The raster is a window onto one global Web Mercator pixel grid, never finer
 * than z16 at 256 px tiles (lib/utils/heatGrid.ts), so a fix keeps its pixel across
 * views. The kernel is an addition (0 = as published).
 */
import { merc, worldPx, type HeatGrid, type HeatSettings } from '$lib/utils/heatGrid';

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

function activities(pos: Fix[], maxGapS: number, maxKmh: number, maxStepM: number): Fix[][] {
	const out: Fix[][] = [];
	let cur: Fix[] = [];
	for (let i = 0; i < pos.length; i++) {
		if (i > 0) {
			const dt = pos[i].t - pos[i - 1].t;
			const d = metres(pos[i - 1], pos[i]);
			const kmh = dt > 0 ? (d / dt) * 3.6 : Infinity;
			if (dt > maxGapS || kmh > maxKmh || d > maxStepM) {
				if (cur.length > 1) out.push(cur);
				cur = [];
			}
		}
		cur.push(pos[i]);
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

/** Liang-Barsky clip of a segment to [0, w) x [0, h); null when outside; [4] is true when the end was cut. */
function clip(
	x0: number,
	y0: number,
	x1: number,
	y1: number,
	w: number,
	h: number
): [number, number, number, number, boolean] | null {
	const dx = x1 - x0;
	const dy = y1 - y0;
	let t0 = 0;
	let t1 = 1;
	const edges: [number, number][] = [
		[-dx, x0],
		[dx, w - 1e-6 - x0],
		[-dy, y0],
		[dy, h - 1e-6 - y0]
	];
	for (const [p, q] of edges) {
		if (p === 0) {
			if (q < 0) return null;
		} else {
			const t = q / p;
			if (p < 0) {
				if (t > t1) return null;
				if (t > t0) t0 = t;
			} else {
				if (t < t0) return null;
				if (t < t1) t1 = t;
			}
		}
	}
	// t * dx can land an ulp outside the window, which would floor to a neighbouring row.
	const X = (v: number) => Math.min(Math.max(v, 0), w - 1e-6);
	const Y = (v: number) => Math.min(Math.max(v, 0), h - 1e-6);
	return [X(x0 + t0 * dx), Y(y0 + t0 * dy), X(x0 + t1 * dx), Y(y0 + t1 * dy), t1 < 1];
}

/**
 * Bresenham, +1 per pixel; the end pixel is left to the next segment. Pixel i
 * covers [i, i+1), so coordinates floor.
 */
function line(
	c: Uint32Array,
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
			if (last) c[y * w + x] += 1;
			return;
		}
		c[y * w + x] += 1;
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
 * both ends; servedM: the tier spacing they were read at, which scales the gap
 * and step rules. Each segment is clipped to the window, so neighbouring tiles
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
	const acc = new Uint32Array(w * h);
	let nAct = 0;
	let nPts = 0;
	let nStop = 0;

	// 2. One offset per UTC day, so it does not change with tier or viewport.
	const offsets = new Map<number, [number, number]>();
	const jitter = (t: number): [number, number] => {
		const day = Math.floor(t / 86_400);
		let o = offsets.get(day);
		if (!o) offsets.set(day, (o = gaussPair(mulberry32(day))));
		return o;
	};

	for (const pos of tracks) {
		for (const act of activities(pos, s.maxGapS + servedM, s.maxKmh, maxStepM(s, servedM))) {
			const kept = dropStops(act, s.stopMs, s.stopWinS, s.stopR);
			nStop += act.length - kept.length;
			if (kept.length < 2) continue;
			nAct++;
			nPts += kept.length;
			let px = 0;
			let py = 0;
			for (let i = 0; i < kept.length; i++) {
				const k = kept[i];
				const [gx, gy] = jitter(k.t);
				const [mx, my] = merc(
					k.lng + (gx * s.jitterM) / (M_PER_DEG * Math.cos((k.lat * Math.PI) / 180)),
					k.lat + (gy * s.jitterM) / M_PER_DEG
				);
				const cx = mx * world - g.x0;
				const cy = my * world - g.y0;
				if (i > 0) {
					const seg = clip(px, py, cx, cy, w, h);
					// A segment cut at the window edge has no next segment here to draw its end pixel.
					if (seg) line(acc, w, seg[0], seg[1], seg[2], seg[3], seg[4] || i === kept.length - 1);
				}
				px = cx;
				py = cy;
			}
		}
	}

	const counts = new Uint16Array(w * h);
	for (let i = 0; i < acc.length; i++) counts[i] = Math.min(65535, acc[i]);
	return { counts, stats: { activities: nAct, points: nPts, stopped: nStop } };
}

/** The longest step `activities` keeps, m: also the read margin a tile needs. */
export function maxStepM(s: HeatSettings, servedM: number): number {
	return s.stepX * Math.max(servedM, s.maxKmh / 3.6);
}
