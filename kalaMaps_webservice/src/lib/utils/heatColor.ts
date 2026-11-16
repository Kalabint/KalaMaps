/**
 * The Heatmap overlay (heatLayer.ts), client side: blur, normalize and colour the line-count
 * raster assembled from /api/heat tiles. It runs over the whole view, not per
 * tile: the colour scale is a neighbourhood function, and a per-tile scale would
 * show every tile edge.
 */
import { turboColor } from '$lib/utils/colormap';

export const RAMPS = ['hot', 'turbo'] as const;
export type Ramp = (typeof RAMPS)[number];

/** 256 RGBA entries, black-body "hot": dark red, red, orange, yellow, white. */
const HOT: Uint8ClampedArray = (() => {
	const stops: [number, number, number, number, number][] = [
		[0, 110, 0, 0, 90],
		[0.35, 210, 30, 0, 200],
		[0.65, 255, 120, 0, 240],
		[0.88, 255, 220, 50, 255],
		[1, 255, 255, 235, 255]
	];
	const lut = new Uint8ClampedArray(256 * 4);
	for (let i = 0; i < 256; i++) {
		const t = i / 255;
		let k = 0;
		while (k < stops.length - 2 && t > stops[k + 1][0]) k++;
		const [ta, ...a] = stops[k];
		const [tb, ...b] = stops[k + 1];
		const f = (t - ta) / (tb - ta);
		for (let ch = 0; ch < 4; ch++) lut[i * 4 + ch] = a[ch] + (b[ch] - a[ch]) * f;
	}
	return lut;
})();

/** Turbo takes the hot ramp's alpha, faint at low heat. */
const LUT: Record<Ramp, Uint8ClampedArray> = {
	hot: HOT,
	turbo: (() => {
		const lut = new Uint8ClampedArray(256 * 4);
		for (let i = 0; i < 256; i++) {
			const [r, g, b] = turboColor(i / 255);
			lut.set([r, g, b, HOT[i * 4 + 3]], i * 4);
		}
		return lut;
	})()
};

export function boxBlur(src: Float32Array, w: number, h: number, r: number): Float32Array {
	const tmp = new Float32Array(src.length);
	const out = new Float32Array(src.length);
	const n = 2 * r + 1;
	for (let y = 0; y < h; y++) {
		let acc = 0;
		for (let x = -r; x <= r; x++) acc += src[y * w + Math.min(w - 1, Math.max(0, x))];
		for (let x = 0; x < w; x++) {
			tmp[y * w + x] = acc / n;
			acc += src[y * w + Math.min(w - 1, x + r + 1)] - src[y * w + Math.max(0, x - r)];
		}
	}
	for (let x = 0; x < w; x++) {
		let acc = 0;
		for (let y = -r; y <= r; y++) acc += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
		for (let y = 0; y < h; y++) {
			out[y * w + x] = acc / n;
			acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
		}
	}
	return out;
}

/**
 * A pixel whose busiest neighbour is a single pass is one pass at most: two single
 * tracks crossing would otherwise widen into a bright square. Busy roads and hotspots keep their peaks.
 */
export function capCrossings(src: Float32Array, w: number, h: number): Float32Array {
	const out = new Float32Array(src);
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			if (src[y * w + x] <= 1) continue;
			let m = 0;
			for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy++) {
				for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) {
					if ((xx !== x || yy !== y) && src[yy * w + xx] > m) m = src[yy * w + xx];
				}
			}
			if (m === 1) out[y * w + x] = 1;
		}
	}
	return out;
}

/**
 * Max filter of radius r (separable): a line becomes 2r+1 px wide and keeps its own
 * count. A fractional r is the linear mix of the two whole radii around it, as blurFrac.
 */
export function dilate(src: Float32Array, w: number, h: number, r: number): Float32Array {
	if (r <= 0) return src;
	const lo = Math.floor(r);
	const f = r - lo;
	const a = lo > 0 ? maxFilter(src, w, h, lo) : src;
	if (f === 0) return a;
	// Radius lo + 1 is radius 1 over radius lo: squares add up.
	const b = maxFilter(a, w, h, 1);
	const out = new Float32Array(src.length);
	for (let i = 0; i < out.length; i++) out[i] = a[i] * (1 - f) + b[i] * f;
	return out;
}

/**
 * Max over [x - r, x + r] along one line of n values read from src at s0 + i * step,
 * written the same way into out; outside the line counts as 0 (values are >= 0).
 * Radius 1 directly; wider by van Herk / Gil-Werman, three compares per value at any
 * radius: in blocks of 2r + 1 over the padded line, the window max is the block-suffix
 * max at its start against the block-prefix max at its end.
 */
let PAD = new Float32Array(0);
let PRE = new Float32Array(0);
let SUF = new Float32Array(0);
function maxLine(
	src: Float32Array,
	out: Float32Array,
	s0: number,
	step: number,
	n: number,
	r: number
): void {
	if (r === 1) {
		let prev = 0;
		let cur = src[s0];
		for (let i = 0; i < n; i++) {
			const next = i + 1 < n ? src[s0 + (i + 1) * step] : 0;
			out[s0 + i * step] = Math.max(prev, cur, next);
			prev = cur;
			cur = next;
		}
		return;
	}
	const k = 2 * r + 1;
	const len = n + 2 * r;
	if (PAD.length < len + k) {
		PAD = new Float32Array(len + k);
		PRE = new Float32Array(len + k);
		SUF = new Float32Array(len + k);
	}
	PAD.fill(0, 0, len + k);
	for (let i = 0; i < n; i++) PAD[i + r] = src[s0 + i * step];
	for (let b = 0; b < len; b += k) {
		const e = Math.min(b + k, len + k);
		let m = 0;
		for (let i = b; i < e; i++) PRE[i] = m = PAD[i] > m ? PAD[i] : m;
		m = 0;
		for (let i = e - 1; i >= b; i--) SUF[i] = m = PAD[i] > m ? PAD[i] : m;
	}
	for (let x = 0; x < n; x++) {
		const a = SUF[x];
		const c = PRE[x + k - 1];
		out[s0 + x * step] = a > c ? a : c;
	}
}

/**
 * Max filter of a whole radius r >= 1, separable. Columns go a row at a time up to
 * radius 3, reading memory in order; wider, van Herk / Gil-Werman down each column.
 */
function maxFilter(src: Float32Array, w: number, h: number, r: number): Float32Array {
	const tmp = new Float32Array(w * h);
	const out = new Float32Array(w * h);
	for (let y = 0; y < h; y++) maxLine(src, tmp, y * w, 1, w, r);
	if (r > 3) {
		for (let x = 0; x < w; x++) maxLine(tmp, out, x, w, h, r);
		return out;
	}
	for (let y = 0; y < h; y++) {
		const o = y * w;
		const k1 = Math.min(h - 1, y + r);
		out.set(tmp.subarray(Math.max(0, y - r) * w, Math.max(0, y - r) * w + w), o);
		for (let k = Math.max(0, y - r) + 1; k <= k1; k++) {
			const t = k * w;
			for (let x = 0; x < w; x++) if (tmp[t + x] > out[o + x]) out[o + x] = tmp[t + x];
		}
	}
	return out;
}

/** Box blur of a fractional radius: the linear mix of the two integer radii around it. */
export function blurFrac(src: Float32Array, w: number, h: number, r: number): Float32Array {
	if (r <= 0) return src;
	const lo = Math.floor(r);
	const f = r - lo;
	const a = lo > 0 ? boxBlur(src, w, h, lo) : src;
	if (f === 0) return a;
	const b = boxBlur(src, w, h, lo + 1);
	const out = new Float32Array(src.length);
	for (let i = 0; i < out.length; i++) out[i] = a[i] * (1 - f) + b[i] * f;
	return out;
}

/** Histogram bins per line count: blurred counts are fractional, 1/16 of a line apart is one bin. */
const BINS_PER_LINE = 16;

/**
 * A block's top count after the crossing cap (capCrossings): all a colour scale
 * takes from it (entriesFromTop). The line width's max filter (dilate) keeps the
 * top, so it is read off the raw counts without either pass.
 */
export function topCount(src: ArrayLike<number>, w: number, h: number): number {
	let top = 0;
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			const v = src[y * w + x];
			if (v <= top) continue;
			let m = 0;
			if (v > 1) {
				for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy++) {
					for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) {
						if ((xx !== x || yy !== y) && src[yy * w + xx] > m) m = src[yy * w + xx];
					}
				}
			}
			top = m === 1 ? Math.max(top, 1) : v;
		}
	}
	return top;
}

/**
 * Each bin's colormap offset on a log scale: log(1 + count) / log(1 + top), top
 * being the neighbourhood's top count (topCount), one entry per bin up to it; a
 * neighbourhood without heat maps to the ramp's end, one off the world (null) to
 * no entries. The method's CDF (a pixel's rank among its neighbourhood's) put
 * most of the ramp between the few distinct low counts of a street: 1 and 2
 * passes read low, low, then HIGH.
 */
export function entriesFromTop(top: number | null): Uint16Array {
	if (top === null) return new Uint16Array(0);
	const entry = new Uint16Array(top * BINS_PER_LINE + 1);
	const den = Math.log1p(top);
	for (let b = 0; b < entry.length; b++) {
		const q = den > 0 ? Math.log1p(b / BINS_PER_LINE) / den : 1;
		entry[b] = Math.min(255, Math.round(q * 255)) * 4;
	}
	return entry;
}

/** The widest tile margin (tileMargin), px. */
export const TILE_MARGIN_MAX = 64;

/** Margin (px) the line width and blur reach around a tile: the tile's window is this much bigger on every side. */
export function tileMargin(kernel: number, width: number): number {
	return Math.min(TILE_MARGIN_MAX, Math.ceil(width) + Math.ceil(kernel) + 1);
}

/**
 * A window of side W holds a B x B tile with margin m of processed counts p.
 * Its value at each pixel is the bilinear blend, between the four nearest tile
 * centres, of those tiles' colormap entries at the pixel's count: maps is the
 * 3 x 3 tiles around, row-major, the tile's own at 4. Neighbouring tiles blend
 * the same pair of maps at their shared edge, so there is no seam. Pixels
 * without heat stay 0, the others at least 4 (the first colormap step).
 */
export function blendEntries(
	p: Float32Array,
	W: number,
	m: number,
	B: number,
	maps: Uint16Array[]
): Float32Array {
	const out = new Float32Array(W * W);
	const edge = 0.5 - 1e-9;
	for (let y = 0; y < W; y++) {
		const v = Math.max(-edge, Math.min(edge, (y - m + 0.5) / B - 0.5));
		const sy = v < 0 ? -1 : 1;
		const fy = Math.abs(v);
		for (let x = 0; x < W; x++) {
			const c = p[y * W + x];
			if (c <= 0) continue;
			const u = Math.max(-edge, Math.min(edge, (x - m + 0.5) / B - 0.5));
			const sx = u < 0 ? -1 : 1;
			const fx = Math.abs(u);
			const bin = Math.round(c * BINS_PER_LINE);
			const at = (map: Uint16Array) => map[Math.min(bin, map.length - 1)];
			const val =
				(1 - fx) * (1 - fy) * at(maps[4]) +
				fx * (1 - fy) * at(maps[4 + sx]) +
				(1 - fx) * fy * at(maps[4 + 3 * sy]) +
				fx * fy * at(maps[4 + 3 * sy + sx]);
			out[y * W + x] = Math.max(4, val);
		}
	}
	return out;
}

/** Colours a field of colormap entries (0..1020; at most 0.5 is no heat). */
export function colorizeIndex(q: Float32Array, ramp: Ramp): Uint8ClampedArray<ArrayBuffer> {
	const lut = LUT[ramp];
	const rgba = new Uint8ClampedArray(q.length * 4);
	for (let i = 0; i < q.length; i++) {
		if (q[i] <= 0.5) continue;
		const c = Math.min(1020, Math.round(q[i] / 4) * 4);
		rgba[i * 4] = lut[c];
		rgba[i * 4 + 1] = lut[c + 1];
		rgba[i * 4 + 2] = lut[c + 2];
		rgba[i * 4 + 3] = lut[c + 3];
	}
	return rgba;
}

/**
 * Value = CDF of the nonzero counts (histogram equalization), mid-rank so ties
 * at very low heat do not quantize to zero; zero heat stays transparent. A
 * histogram over 1/16-line bins, two passes over the raster: a sort and a
 * binary search per value took 856 ms on 6.55 MP.
 */
export function colorize(
	counts: Float32Array,
	w: number,
	h: number,
	ramp: Ramp,
	/** The CDF is built over this window only and applied to the whole raster; default all of it. */
	rect: { x0: number; y0: number; w: number; h: number } = { x0: 0, y0: 0, w, h }
): { rgba: Uint8ClampedArray<ArrayBuffer>; pixels: number; maxCount: number } {
	let maxBin = 0;
	for (let i = 0; i < counts.length; i++) {
		const b = Math.round(counts[i] * BINS_PER_LINE);
		if (b > maxBin) maxBin = b;
	}
	const hist = new Uint32Array(maxBin + 1);
	let n = 0;
	for (let y = Math.max(0, rect.y0); y < Math.min(h, rect.y0 + rect.h); y++) {
		for (let x = Math.max(0, rect.x0); x < Math.min(w, rect.x0 + rect.w); x++) {
			const v = counts[y * w + x];
			if (v > 0) {
				hist[Math.round(v * BINS_PER_LINE)]++;
				n++;
			}
		}
	}
	// Each bin's mid-rank quantile as a colormap entry; bins empty inside the
	// window still get the quantile where they fall, so the outside maps too.
	const entry = new Uint16Array(maxBin + 1);
	let below = 0;
	for (let b = 0; b <= maxBin; b++) {
		const q = n ? (below + hist[b] / 2) / n : 1;
		entry[b] = Math.min(255, Math.round(q * 255)) * 4;
		below += hist[b];
	}
	const lut = LUT[ramp];
	const rgba = new Uint8ClampedArray(w * h * 4);
	let pixels = 0;
	for (let i = 0; i < counts.length; i++) {
		if (counts[i] <= 0) continue;
		pixels++;
		const c = entry[Math.round(counts[i] * BINS_PER_LINE)];
		rgba[i * 4] = lut[c];
		rgba[i * 4 + 1] = lut[c + 1];
		rgba[i * 4 + 2] = lut[c + 2];
		rgba[i * 4 + 3] = lut[c + 3];
	}
	return { rgba, pixels, maxCount: maxBin / BINS_PER_LINE };
}

/** The ramp from its first step (one track) to the top (the neighbourhood's most), as a CSS gradient, as drawn. */
export function heatScale(ramp: Ramp): string {
	const n = 9;
	const q = Float32Array.from({ length: n }, (_, i) => 4 + (i * 1016) / (n - 1));
	const c = colorizeIndex(q, ramp);
	const stops = Array.from(
		{ length: n },
		(_, i) =>
			`rgba(${c[i * 4]}, ${c[i * 4 + 1]}, ${c[i * 4 + 2]}, ${(c[i * 4 + 3] / 255).toFixed(2)})`
	);
	return `linear-gradient(to right, ${stops.join(', ')})`;
}
