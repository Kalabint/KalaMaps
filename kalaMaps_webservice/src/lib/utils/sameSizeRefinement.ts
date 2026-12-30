/**
 * Which cached hexagon tiles deck's TileLayer draws (its `refinementStrategy`). Deck's own rule
 * stands any loaded zoom in for a missing tile, and another zoom can hold hexagons of another
 * size (shared/h3Resolution.ts), which then come back over the map on a pan or a zoom. It also
 * draws a parent and those of its children that are in on top of each other; here the parent
 * stays alone until all that replaces it is in.
 */
import { zoomToResolution } from '$lib/shared/h3Resolution';

/** The part of deck's Tile2DHeader read and set here. */
export interface RefinedTile {
	index: { z: number };
	content: unknown;
	isSelected: boolean;
	isVisible: boolean;
	isLoaded: boolean;
	parent: RefinedTile | null;
	children: RefinedTile[] | null;
	setNeedsReload(): void;
}

/** Whether it has cells to draw: a failed load has none and gets a stand-in too. */
const usable = (t: RefinedTile) => t.content != null;

/** Draws the nearest usable ancestor of that size (or itself), else the usable children. */
function standIn(tile: RefinedTile, fits: (t: RefinedTile) => boolean): boolean {
	for (let t: RefinedTile | null = tile; t; t = t.parent) {
		if (usable(t) && fits(t)) return (t.isVisible = true);
	}
	const below = (t: RefinedTile): boolean =>
		(t.children ?? []).reduce((found, c) => {
			if (usable(c) && fits(c)) return (c.isVisible = true);
			return below(c) || found;
		}, false);
	return below(tile);
}

/**
 * One per map: it remembers the size the view was last complete in, across the layer's rebuilds.
 * Only that size fills in for a missing one, and only until the view is complete in the new one.
 */
export function sameSizeRefinement(sizeOf: (z: number) => number = zoomToResolution) {
	let complete: number | null = null;
	return (tiles: RefinedTile[]): void => {
		for (const t of tiles) {
			t.isVisible = false;
			// A failed load: ask again when the view comes back to it, not while it stays (a loop).
			if (!t.isSelected && t.isLoaded && t.content === null) t.setNeedsReload();
		}
		const selected = tiles.filter((t) => t.isSelected);
		if (!selected.length) return;
		const wanted = sizeOf(Math.max(...selected.map((t) => t.index.z)));
		for (const tile of selected) {
			const size = sizeOf(tile.index.z);
			if (standIn(tile, (t) => sizeOf(t.index.z) === size) || complete === wanted) continue;
			// Before the first complete view there is no old size: anything loaded helps.
			standIn(tile, (t) => complete === null || sizeOf(t.index.z) === complete);
		}
		// Never one tile over another: what lies under a drawn one waits, or two sizes of cells
		// (or the same cells twice) would show on one spot.
		for (const t of tiles) {
			if (!t.isVisible) continue;
			for (let p = t.parent; p; p = p.parent) {
				if (p.isVisible) {
					t.isVisible = false;
					break;
				}
			}
		}
		if (selected.every((t) => t.isLoaded)) complete = wanted;
	};
}
