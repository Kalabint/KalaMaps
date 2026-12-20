/**
 * Lazy paging: `use:loadOnVisible` on a sentinel under a list calls `load` while
 * the sentinel is in view and `allowed` (nothing loading, more to load, no
 * error). The observer only fires on a change, so each time the parameter
 * changes (a page landed, loading is allowed again) the observer is built anew:
 * a sentinel still in view fires again, and a list shorter than its scroller
 * keeps filling until it fills it or has everything.
 *
 * "In view" reaches `ahead` scroller heights below the visible area, so the next
 * page is already requested while the reader is still well above the end. The
 * lists scroll inside panels, so the observer's root is the nearest scrolling
 * ancestor (a margin has no effect on an implicit viewport root there).
 */
export interface LoadOnVisible {
	load: () => void;
	allowed: boolean;
	/** Scroller heights to look ahead; 0 loads only once the sentinel is visible. Default AHEAD. */
	ahead?: number;
}

/**
 * Two heights: one page usually lands well within the time the reader needs to
 * scroll one height, and the second absorbs a fast fling or a slow response.
 * Much more would fetch pages nobody reaches on lists with many pages.
 */
export const AHEAD = 2;

/** The nearest ancestor that scrolls vertically, or null (the viewport). */
export function findScrollRoot(
	node: HTMLElement,
	overflowY: (el: HTMLElement) => string = (el) => getComputedStyle(el).overflowY
): HTMLElement | null {
	for (let el = node.parentElement; el; el = el.parentElement) {
		const v = overflowY(el);
		if (v === 'auto' || v === 'scroll' || v === 'overlay') return el;
	}
	return null;
}

/** The observer's rootMargin: `ahead` heights of extra reach below the root. */
export function aheadMargin(height: number, ahead: number): string {
	return `0px 0px ${Math.max(0, Math.round(height * ahead))}px 0px`;
}

export function loadOnVisible(node: HTMLElement, opts: LoadOnVisible) {
	let o = opts;
	let io: IntersectionObserver;
	const observe = () => {
		const root = findScrollRoot(node);
		const h = root?.clientHeight || window.innerHeight;
		io = new IntersectionObserver(
			(entries) => {
				if (o.allowed && entries.some((e) => e.isIntersecting)) o.load();
			},
			{ root, rootMargin: aheadMargin(h, o.ahead ?? AHEAD) }
		);
		io.observe(node);
	};
	observe();
	return {
		update(next: LoadOnVisible) {
			o = next;
			io.disconnect();
			observe();
		},
		destroy: () => io.disconnect()
	};
}
