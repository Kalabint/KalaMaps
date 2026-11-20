/**
 * Lazy paging: `use:loadOnVisible` on a sentinel under a list calls `load` while
 * the sentinel is in view and `allowed` (nothing loading, more to load, no
 * error). The observer only fires on a change, so each time the parameter
 * changes (a page landed, loading is allowed again) the sentinel is observed
 * anew: one still in view fires again, and a list shorter than its scroller
 * keeps filling until it fills it or has everything.
 */
export interface LoadOnVisible {
	load: () => void;
	allowed: boolean;
}

export function loadOnVisible(node: HTMLElement, opts: LoadOnVisible) {
	let o = opts;
	const io = new IntersectionObserver((entries) => {
		if (o.allowed && entries.some((e) => e.isIntersecting)) o.load();
	});
	io.observe(node);
	return {
		update(next: LoadOnVisible) {
			o = next;
			io.unobserve(node);
			io.observe(node);
		},
		destroy: () => io.disconnect()
	};
}
