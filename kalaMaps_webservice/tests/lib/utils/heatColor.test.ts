import { describe, expect, it } from 'vitest';
import { addToHist, colorize, colorizeWith, entriesFromHist } from '$lib/utils/heatColor';

/** Counts with a spread of values, some zero. */
function sample(w: number, h: number): Float32Array {
	const c = new Float32Array(w * h);
	for (let i = 0; i < c.length; i++) c[i] = i % 7 === 0 ? 0 : ((i * 37) % 23) / 4;
	return c;
}

describe('shared colormap', () => {
	it('colours a raster exactly as colorize does with the entries of its own histogram', () => {
		const w = 40;
		const h = 30;
		const counts = sample(w, h);
		const hist: number[] = [];
		const n = addToHist(hist, counts);
		const shared = colorizeWith(counts, 'hot', entriesFromHist(hist, n));
		expect(Array.from(shared)).toEqual(Array.from(colorize(counts, w, h, 'hot').rgba));
	});

	it('clamps values above the reference to its last entry and leaves zeros transparent', () => {
		const ref = new Float32Array([1, 1, 2, 2, 3]);
		const hist: number[] = [];
		const entry = entriesFromHist(hist, addToHist(hist, ref));
		const out = colorizeWith(new Float32Array([0, 3, 100]), 'hot', entry);
		expect(out[3]).toBe(0);
		expect(Array.from(out.slice(4, 8))).toEqual(Array.from(out.slice(8, 12)));
	});
});
