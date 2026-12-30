import { describe, it, expect } from 'vitest';
import { sameSizeRefinement, type RefinedTile } from '$lib/utils/sameSizeRefinement';

type Tile = RefinedTile & { children: Tile[] };

/** A tile at zoom z under `parent`; loaded unless said otherwise. */
function tile(z: number, parent: Tile | null = null, loaded = true): Tile {
	const t: Tile = {
		index: { z },
		content: loaded ? [] : null,
		isSelected: false,
		isVisible: false,
		isLoaded: loaded,
		parent,
		children: [],
		setNeedsReload: () => (t.isLoaded = false)
	};
	parent?.children.push(t);
	return t;
}

const load = (t: Tile) => Object.assign(t, { isLoaded: true, content: [] });

/** One frame: deck marks the view's tiles selected and visible, then asks the rule. */
function frame(rule: (t: Tile[]) => void, all: Tile[], view: Tile[]): number[] {
	for (const t of all) t.isSelected = t.isVisible = view.includes(t);
	rule(all);
	return all.filter((t) => t.isVisible).map((t) => t.index.z);
}

describe('sameSizeRefinement', () => {
	it('keeps another size off a view that was complete once', () => {
		const rule = sameSizeRefinement();
		const coarse = tile(12);
		const here = tile(14, coarse);
		expect(frame(rule, [coarse, here], [here])).toEqual([14]);
		const next = tile(14, coarse, false);
		expect(frame(rule, [coarse, here, next], [next])).toEqual([]);
	});

	it('lets a tile of the same size stand in, above or below', () => {
		const rule = sameSizeRefinement();
		const above = tile(13);
		const wanted = tile(14, above, false);
		expect(frame(rule, [above, wanted], [wanted])).toEqual([13]);
		const gone = tile(13, null, false);
		const below = tile(14, gone);
		expect(frame(rule, [gone, below], [gone])).toEqual([14]);
	});

	it('keeps the old size while crossing, until the new one is complete', () => {
		const rule = sameSizeRefinement();
		const old = tile(12);
		expect(frame(rule, [old], [old])).toEqual([12]);
		const a = tile(13, old, false);
		const b = tile(13, old, false);
		expect(frame(rule, [old, a, b], [a, b])).toEqual([12]);
		load(a);
		expect(frame(rule, [old, a, b], [a, b])).toEqual([12]);
		load(b);
		expect(frame(rule, [old, a, b], [a, b])).toEqual([13, 13]);
		const later = tile(13, old, false);
		expect(frame(rule, [old, a, b, later], [later])).toEqual([]);
	});

	it('keeps a parent alone until all four of its children are in', () => {
		const rule = sameSizeRefinement();
		const old = tile(12);
		frame(rule, [old], [old]);
		const kids = [1, 2, 3, 4].map(() => tile(13, old, false));
		const all = [old, ...kids];
		for (const k of kids.slice(0, 3)) {
			load(k);
			frame(rule, all, kids);
			expect(all.filter((t) => t.isVisible)).toEqual([old]);
		}
		load(kids[3]);
		frame(rule, all, kids);
		expect(all.filter((t) => t.isVisible)).toEqual(kids);
	});

	it('draws nothing under a tile that stands in, also with the same cells or two zooms down', () => {
		const rule = sameSizeRefinement();
		const above = tile(13);
		const mid = tile(14, above, false);
		const a = tile(15, mid);
		const b = tile(15, mid, false);
		expect(frame(rule, [above, mid, a, b], [a, b])).toEqual([13]);
	});

	it('does not take a third size for the old one over two limits', () => {
		const rule = sameSizeRefinement();
		const coarse = tile(7);
		const mid = tile(10, coarse);
		const fine = tile(13, mid);
		frame(rule, [coarse, mid, fine], [fine]);
		coarse.content = null;
		coarse.isLoaded = false;
		expect(frame(rule, [coarse, mid, fine], [coarse])).toEqual([13]);
	});

	it('draws anything loaded before the first complete view', () => {
		const rule = sameSizeRefinement();
		const coarse = tile(12);
		const wanted = tile(13, coarse, false);
		expect(frame(rule, [coarse, wanted], [wanted])).toEqual([12]);
	});

	it('marks a failed tile to be asked again only once the view has left it', () => {
		const rule = sameSizeRefinement();
		const failed = tile(13);
		failed.content = null;
		const elsewhere = tile(13);
		frame(rule, [failed, elsewhere], [failed]);
		expect(failed.isLoaded).toBe(true);
		frame(rule, [failed, elsewhere], [elsewhere]);
		expect(failed.isLoaded).toBe(false);
	});

	it('keeps its memory per map', () => {
		const one = sameSizeRefinement();
		const two = sameSizeRefinement();
		const coarse = tile(12);
		frame(one, [coarse], [coarse]);
		const wanted = tile(13, coarse, false);
		const other = tile(8);
		frame(two, [other], [other]);
		expect(frame(one, [coarse, wanted], [wanted])).toEqual([12]);
		expect(frame(two, [coarse, wanted], [wanted])).toEqual([]);
	});
});
