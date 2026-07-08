/**
 * Parsed-tile LRU cache + the deck-requested tile registry.
 *
 * The cache stores decoded JSON arrays keyed by the tile URL. DeckGL's
 * getTileData (DeckGLOverlay, TiledH3HexagonLayer) is the sole reader AND
 * records every tile index it fetches; the prefetch warm loops build their
 * URLs from exactly those indices. Deck is the source of truth for z/x/y —
 * computing tiles independently (own zoom rounding + snap tables) is how the
 * warm and foreground URLs drifted apart and the cache served nothing.
 */

export interface TileIndex {
	z: number;
	x: number;
	y: number;
}

const deckTiles = new Map<string, TileIndex>();

export function recordDeckTile(z: number, x: number, y: number): void {
	if (deckTiles.size > 32) deckTiles.clear(); // viewport moved on; drop stale
	deckTiles.set(`${z}/${x}/${y}`, { z, x, y });
}

/** Snapshot of the tile indices deck currently cares about. */
export function currentDeckTiles(): TileIndex[] {
	return [...deckTiles.values()];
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
