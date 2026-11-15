import { describe, expect, it } from 'vitest';
import {
	blendEntries,
	capCrossings,
	colorizeIndex,
	dilate,
	entriesFromTop,
	topCount
} from '$lib/utils/heatColor';

/** A 3 x 3 set of colormaps, each flat at the given offset (0..1020). */
const flat = (own: number, others: number): Uint16Array[] =>
	Array.from({ length: 9 }, (_, i) => new Uint16Array(64).fill(i === 4 ? own : others));

describe('normalisation', () => {
	it('log-scales the entries up to the top count', () => {
		const entry = entriesFromTop(3);
		// bins of 1/16 line: count 1 is bin 16, 2 is 32, the top count 3 is 48
		const at = (c: number) => Math.round((Math.log1p(c) / Math.log1p(3)) * 255) * 4;
		expect(entry.length).toBe(49);
		expect(entry[16]).toBe(at(1));
		expect(entry[32]).toBe(at(2));
		expect(entry[48]).toBe(1020);
		// No heat: one entry at the ramp's end; off the world: none.
		expect(Array.from(entriesFromTop(0))).toEqual([1020]);
		expect(entriesFromTop(null).length).toBe(0);
	});

	it('takes the top count the crossing cap and line width leave', () => {
		let seed = 11;
		const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
		for (const [w, h] of [
			[37, 23],
			[64, 64],
			[3, 3]
		]) {
			for (let k = 0; k < 20; k++) {
				const src = new Uint16Array(w * h);
				// Sparse single passes with a few crossings and busier pixels.
				for (let i = 0; i < src.length; i++) if (rnd() < 0.1) src[i] = rnd() < 0.8 ? 1 : 2 + Math.floor(rnd() * 5);
				for (const width of [0, 1, 1.5, 5]) {
					const p = dilate(capCrossings(Float32Array.from(src), w, h), w, h, width);
					expect(topCount(src, w, h)).toBe(p.reduce((a, b) => Math.max(a, b), 0));
				}
			}
		}
	});

	it('blends the four nearest tile maps bilinearly, so neighbouring tiles continue each other', () => {
		const B = 8;
		const p = new Float32Array(B * B).fill(1);
		// Maps flat in y; 400 to the left of the boundary between tiles A and B, 800 to its right.
		const maps = (cols: number[]) =>
			Array.from({ length: 9 }, (_, i) => new Uint16Array(64).fill(cols[i % 3]));
		const a = blendEntries(p, B, 0, B, maps([400, 400, 800]));
		const b = blendEntries(p, B, 0, B, maps([400, 800, 800]));
		const mid = 4 * B;
		// A's last pixel and B's first are one pixel apart on a slope of (800 - 400) per tile.
		expect(a[mid + B - 1]).toBeCloseTo(575, 3);
		expect(b[mid]).toBeCloseTo(625, 3);
		expect(b[mid] - a[mid + B - 1]).toBeCloseTo((800 - 400) / B, 3);
		// A tile's centre pixels take mostly their own map.
		expect(a[mid + 3]).toBeCloseTo(400, 3);
		expect(a[mid + 4]).toBeCloseTo(400 + 0.0625 * 400, 3);
	});

	it('leaves pixels without heat at 0 and gives the rest at least the first step', () => {
		const W = 4;
		const p = new Float32Array(W * W);
		p[5] = 1;
		const q = blendEntries(p, W, 0, W, flat(0, 0));
		expect(q[0]).toBe(0);
		expect(q[5]).toBe(4);
		const rgba = colorizeIndex(q, 'hot');
		expect(rgba[3]).toBe(0);
		expect(rgba[5 * 4 + 3]).toBeGreaterThan(0);
	});
});

describe('dilate', () => {
	/** The max over the clamped (2r+1)^2 square, per pixel. */
	function naive(src: Float32Array, w: number, h: number, r: number): Float32Array {
		const out = new Float32Array(w * h);
		for (let y = 0; y < h; y++)
			for (let x = 0; x < w; x++) {
				let m = 0;
				for (let yy = Math.max(0, y - r); yy <= Math.min(h - 1, y + r); yy++)
					for (let xx = Math.max(0, x - r); xx <= Math.min(w - 1, x + r); xx++)
						m = Math.max(m, src[yy * w + xx]);
				out[y * w + x] = m;
			}
		return out;
	}

	it('matches the square max at whole and fractional radii, edges included', () => {
		let seed = 7;
		const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
		for (const [w, h] of [
			[37, 23],
			[5, 41],
			[64, 64]
		]) {
			const src = new Float32Array(w * h);
			for (let i = 0; i < src.length; i++) if (rnd() < 0.08) src[i] = Math.floor(rnd() * 9) + 1;
			for (const r of [1, 2, 3, 5, 9, 1.5, 2.25]) {
				const lo = Math.floor(r);
				const f = r - lo;
				const a = naive(src, w, h, lo);
				const b = f ? naive(src, w, h, lo + 1) : a;
				const want = f ? a.map((v, i) => v * (1 - f) + b[i] * f) : a;
				expect(Array.from(dilate(src, w, h, r))).toEqual(Array.from(want));
			}
		}
	});
});
