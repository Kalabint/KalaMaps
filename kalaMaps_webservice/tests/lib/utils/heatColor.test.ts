import { describe, expect, it } from 'vitest';
import { addToHist, blendEntries, colorizeIndex, entriesFromHist } from '$lib/utils/heatColor';

/** A 3 x 3 set of colormaps, each flat at the given offset (0..1020). */
const flat = (own: number, others: number): Uint16Array[] =>
	Array.from({ length: 9 }, (_, i) => new Uint16Array(64).fill(i === 4 ? own : others));

describe('normalisation', () => {
	it('turns a histogram into mid-rank quantile entries', () => {
		const counts = new Float32Array([1, 1, 2, 2, 3, 0]);
		const hist: number[] = [];
		const n = addToHist(hist, counts);
		expect(n).toBe(5);
		const entry = entriesFromHist(hist, n);
		// bin 16 (count 1) holds 2 of 5 pixels, bin 32 holds 2, bin 48 holds 1
		expect(entry[16]).toBe(Math.round(((0 + 1) / 5) * 255) * 4);
		expect(entry[32]).toBe(Math.round(((2 + 1) / 5) * 255) * 4);
		expect(entry[48]).toBe(Math.round(((4 + 0.5) / 5) * 255) * 4);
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
