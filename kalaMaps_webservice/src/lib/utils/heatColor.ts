/**
 * /statistics/heat, client side: blur, normalize and colour the line-count
 * raster assembled from /api/heat tiles. It runs over the whole view, not per
 * tile: The method's CDF is a neighbourhood function, and a per-tile CDF would show
 * every tile edge.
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
	const b = maxFilter(src, w, h, lo + 1);
	const out = new Float32Array(src.length);
	for (let i = 0; i < out.length; i++) out[i] = a[i] * (1 - f) + b[i] * f;
	return out;
}

/** Max filter of a whole radius r >= 1. */
function maxFilter(src: Float32Array, w: number, h: number, r: number): Float32Array {
	const tmp = new Float32Array(w * h);
	const out = new Float32Array(w * h);
	for (let y = 0; y < h; y++) {
		const o = y * w;
		for (let x = 0; x < w; x++) {
			let m = 0;
			for (let k = Math.max(0, x - r); k <= Math.min(w - 1, x + r); k++)
				if (src[o + k] > m) m = src[o + k];
			tmp[o + x] = m;
		}
	}
	for (let y = 0; y < h; y++) {
		const k0 = Math.max(0, y - r);
		const k1 = Math.min(h - 1, y + r);
		for (let x = 0; x < w; x++) {
			let m = 0;
			for (let k = k0; k <= k1; k++) if (tmp[k * w + x] > m) m = tmp[k * w + x];
			out[y * w + x] = m;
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

/** CDF bins per line count: blurred counts are fractional, 1/16 of a line apart is one bin. */
const BINS_PER_LINE = 16;

/**
 * The CDF colormap in two steps, for tiles that share one mapping instead of
 * each building its own: histogram the nonzero values of a processed raster,
 * then turn the summed histogram into one colormap entry per bin.
 */
export function addToHist(hist: number[], counts: Float32Array): number {
	let maxBin = 0;
	for (let i = 0; i < counts.length; i++) {
		const b = Math.round(counts[i] * BINS_PER_LINE);
		if (b > maxBin) maxBin = b;
	}
	while (hist.length <= maxBin) hist.push(0);
	let n = 0;
	for (let i = 0; i < counts.length; i++) {
		if (counts[i] > 0) {
			hist[Math.round(counts[i] * BINS_PER_LINE)]++;
			n++;
		}
	}
	return n;
}

/** The mid-rank quantile of each bin as a colormap offset (colorize's entries). */
export function entriesFromHist(hist: number[], n: number): Uint16Array {
	const entry = new Uint16Array(hist.length);
	let below = 0;
	for (let b = 0; b < hist.length; b++) {
		const q = n ? (below + hist[b] / 2) / n : 1;
		entry[b] = Math.min(255, Math.round(q * 255)) * 4;
		below += hist[b];
	}
	return entry;
}

/** Margin (px) the line width and blur reach around a tile: the tile's window is this much bigger on every side. */
export function tileMargin(kernel: number, width: number): number {
	return Math.min(64, Math.ceil(width) + Math.ceil(kernel) + 1);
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
