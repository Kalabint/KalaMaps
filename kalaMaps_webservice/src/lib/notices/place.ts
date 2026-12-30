import { writable } from 'svelte/store';

/**
 * Where the notice pill goes: the lower middle of the map's free part, above
 * what lies there. Whoever draws something the pill must not cover says so with
 * `use:noticeClear`; without a map it keeps the lower middle of the window.
 */

/**
 * `map`: the map itself. `side`: a column over the map's left, the pill centres
 * beside it. `box`: anything else, the pill goes above it where they would meet.
 */
export type Obstacle = 'map' | 'side' | 'box';

export const obstacles = writable<ReadonlyMap<Element, Obstacle>>(new Map());

/** Space between the pill and what it keeps clear of, px. */
const GAP = 8;
/** Above the window's bottom edge without a map: clear of a phone's bottom menu (56 px). */
export const PAGE_BOTTOM = 72;

export function noticeClear(node: Element, kind: Obstacle | null = 'box') {
	const set = (k: Obstacle | null) =>
		obstacles.update((all) => {
			const next = new Map(all);
			if (k) next.set(node, k);
			else next.delete(node);
			return next;
		});
	set(kind);
	return { update: set, destroy: () => set(null) };
}

type Rect = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom' | 'width' | 'height'>;

/** The centre of a `pill` (px from the window's left) and its distance from the window's bottom. */
export function placeNotice(
	pill: { width: number; height: number },
	view: { width: number; height: number },
	around: readonly { kind: Obstacle; rect: Rect }[]
): { x: number; bottom: number; room: number } {
	const seen = around.filter((o) => o.rect.width > 0 && o.rect.height > 0);
	let left = 0;
	let bottom: number | null = null;
	for (const { kind, rect } of seen) {
		if (kind === 'map') {
			left = Math.max(left, rect.left);
			bottom = Math.max(bottom ?? 0, view.height - rect.bottom + 2 * GAP);
		}
		// A column as wide as the window covers the map altogether: nothing to centre beside.
		if (kind === 'side' && rect.right < view.width / 2) left = Math.max(left, rect.right);
	}
	bottom ??= PAGE_BOTTOM;
	const x = left + (view.width - left) / 2;
	// From the lowest box up: each one the pill would meet lifts it over itself.
	const boxes = seen.filter((o) => o.kind === 'box').sort((a, b) => b.rect.bottom - a.rect.bottom);
	for (const { rect } of boxes) {
		const beside = rect.right <= x - pill.width / 2 || rect.left >= x + pill.width / 2;
		const foot = view.height - bottom;
		if (beside || rect.top >= foot + GAP || rect.bottom <= foot - pill.height - GAP) continue;
		bottom = view.height - rect.top + GAP;
	}
	const top = view.height - pill.height - GAP;
	return { x, bottom: Math.min(bottom, top), room: view.width - left };
}
