/**
 * Decides when a live position for a device the page does not list should
 * re-fetch the device list. Each key is asked for once per page lifetime: a key
 * that stays unknown after its refresh (not authorised, hidden) never fires
 * again, however long the relay keeps sending it. Refreshes are spaced by
 * `throttleMs`; keys arriving inside the window wait for one trailing refresh.
 */
export interface RefreshDecision {
	/** Refresh the list now. */
	refresh: boolean;
	/** Call check again after this many ms (a trailing refresh is due), else null. */
	waitMs: number | null;
}

export function createUnknownDeviceWatch(throttleMs = 5000) {
	const asked = new Set<string>();
	const pending = new Set<string>();
	let lastRefresh = -Infinity;

	return {
		/** `known`: the full authorised keys; `liveKeys`: keys of the live positions. */
		check(known: ReadonlySet<string>, liveKeys: Iterable<string>, now: number): RefreshDecision {
			for (const k of liveKeys) if (!known.has(k) && !asked.has(k)) pending.add(k);
			// A pending key the list has since caught up with needs no refresh.
			for (const k of pending) if (known.has(k)) pending.delete(k);
			if (pending.size === 0) return { refresh: false, waitMs: null };
			const wait = lastRefresh + throttleMs - now;
			if (wait > 0) return { refresh: false, waitMs: wait };
			for (const k of pending) asked.add(k);
			pending.clear();
			lastRefresh = now;
			return { refresh: true, waitMs: null };
		}
	};
}
