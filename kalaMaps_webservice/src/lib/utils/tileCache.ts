/**
 * Parsed-tile LRU cache and snap-zoom helpers.
 *
 * The cache stores decoded JSON arrays keyed by the canonical (snapped) tile URL.
 * When DeckGL's getTileData hits a cached entry it receives the pre-parsed array
 * immediately — zero network round-trip, zero JSON.parse cost.
 *
 * The snap helpers are the client-side mirror of src/lib/server/h3Resolution.ts.
 * They operate on the ResolutionBreakpoint objects delivered by /api/h3-resolution-config.
 */

// Re-export the type so consumers only need one import.
export type { ResolutionBreakpoint } from '$lib/server/h3Resolution';
import type { ResolutionBreakpoint } from '$lib/server/h3Resolution';

/** Return the canonical (snapped) zoom level for a given z and breakpoint table. */
export function snapZoomFromBreakpoints(z: number, breakpoints: ResolutionBreakpoint[]): number {
	const bp = breakpoints.find((b) => z < b.maxZoom);
	if (!bp || bp.snapZ < 0) return z; // no-snap bands
	return bp.snapZ;
}

// ---------------------------------------------------------------------------
// LRU cache
// ---------------------------------------------------------------------------

class LRUCache<K, V> {
	private readonly cache = new Map<K, V>();
	constructor(private readonly maxSize: number) {}

	has(key: K): boolean {
		return this.cache.has(key);
	}

	get(key: K): V | undefined {
		if (!this.cache.has(key)) return undefined;
		// Move to tail (most-recently-used position).
		const val = this.cache.get(key)!;
		this.cache.delete(key);
		this.cache.set(key, val);
		return val;
	}

	set(key: K, val: V): void {
		if (this.cache.has(key)) this.cache.delete(key);
		else if (this.cache.size >= this.maxSize) {
			// Evict LRU entry (Map iterates in insertion order).
			this.cache.delete(this.cache.keys().next().value as K);
		}
		this.cache.set(key, val);
	}
}

/**
 * Module-level singleton.  400 entries × ~50 KB average ≈ 20 MB ceiling.
 * Covers all 24 bins for the visible viewport tiles with room to spare.
 */
export const tileParseCache = new LRUCache<string, unknown[]>(400);
