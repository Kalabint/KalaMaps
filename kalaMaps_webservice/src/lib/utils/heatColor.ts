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
