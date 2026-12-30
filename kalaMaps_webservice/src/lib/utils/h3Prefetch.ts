import { loadTile, type TileIndex } from './tileCache';

export type { TileIndex };

/**
 * Manages prefetch requests for H3 tile data.
 *
 * Two layers:
 *  - schedule(): adjacent-bin prefetch, debounced. Does NOT abort in-flight
 *    requests from previous calls — they keep warming the cache even after
 *    the slider moves on.
 *  - startWarm(): background warmer that fires requests for ALL bins starting
 *    from currentBin outward. Only cancelled by cancel() (context change).
 *
 * cancel() aborts everything — call on mode/direction/viewport context changes.
 *
 * Every tile goes through loadTile (tileCache): cached ones cost nothing, the
 * rest wait in its queue behind the tiles on screen, and DeckGL's getTileData
 * serves bin changes from the same cache. Tile indices
 * MUST come from currentDeckTiles() so warm URLs equal foreground URLs.
 */
export class PrefetchManager {
	private controllers = new Set<AbortController>();
	private timer: ReturnType<typeof setTimeout> | null = null;
	private warmController: AbortController | null = null;
	public pending = 0;
	private spare: AbortController | null = null;
	private spareKey = '';
	private onPendingChange: ((n: number) => void) | null;
	private onBinLoaded: ((bin: number) => void) | null;

	constructor(onPendingChange?: (n: number) => void, onBinLoaded?: (bin: number) => void) {
		this.onPendingChange = onPendingChange ?? null;
		this.onBinLoaded = onBinLoaded ?? null;
	}

	private notify() {
		this.onPendingChange?.(this.pending);
	}

	/** Withdraw everything still waiting — call on mode/direction/major context changes. */
	cancel() {
		if (this.timer) {
			clearTimeout(this.timer);
			this.timer = null;
		}
		this.controllers.forEach((c) => c.abort());
		this.controllers.clear();
		this.warmController?.abort();
		this.warmController = null;
		this.pending = 0;
		this.notify();
	}

	/**
	 * Takes tiles into stock behind everything else, in place of the ones asked for before:
	 * those no longer among them are withdrawn. cancel() leaves them; they follow the view alone.
	 */
	stock(urls: string[]) {
		const key = urls.join(' ');
		if (key === this.spareKey) return;
		const ctrl = new AbortController();
		// The new ones first, so that a tile in both keeps its request.
		for (const u of urls) void loadTile(u, ctrl.signal, false, true);
		this.spare?.abort();
		this.spare = ctrl;
		this.spareKey = key;
	}

	/** Withdraws what stock() asked for. */
	dropStock() {
		this.spare?.abort();
		this.spare = null;
		this.spareKey = '';
	}

	/**
	 * Schedule a debounced adjacent-bin prefetch.
	 * Cancels the pending timer but does NOT abort in-flight fetches from
	 * previous calls — those keep running and populate the cache.
	 */
	schedule(delayMs: number, fn: (signal: AbortSignal) => void) {
		if (this.timer) clearTimeout(this.timer);
		const ctrl = new AbortController();
		this.controllers.add(ctrl);
		this.timer = setTimeout(() => {
			this.timer = null;
			fn(ctrl.signal);
		}, delayMs);
	}

	/**
	 * Load a batch of URLs into the tile cache.
	 * When ALL urls in the batch complete (and signal was not aborted), fires
	 * onBinLoaded(bin).
	 */
	fetch(urls: string[], signal: AbortSignal, bin?: number) {
		this._fetchBatch(urls, signal, bin, true);
	}

	/** Shared loop for fetch() and startWarm(). trackPending
	 * drives the foreground activity indicator; the warmer stays silent there. */
	private _fetchBatch(
		urls: string[],
		signal: AbortSignal,
		bin: number | undefined,
		trackPending: boolean
	) {
		if (urls.length === 0) return;
		if (trackPending) {
			this.pending += urls.length;
			this.notify();
		}
		let remaining = urls.length;
		for (const u of urls) {
			void loadTile(u, signal).finally(() => {
				if (trackPending) {
					this.pending = Math.max(0, this.pending - 1);
					this.notify();
				}
				remaining--;
				if (remaining === 0 && bin !== undefined && !signal.aborted) {
					this.onBinLoaded?.(bin);
				}
			});
		}
	}

	/**
	 * Background warmer: fire requests for ALL bins 0..maxBin, starting from
	 * currentBin and working outward. Parses and caches each response.
	 * Calls onBinLoaded(bin) as each bin's tiles complete.
	 * Runs until cancelled — unaffected by schedule() calls.
	 */
	startWarm(
		currentBin: number,
		maxBin: number,
		tiles: TileIndex[],
		collapse: 'none' | 'day',
		customOrder?: number[],
		speedFloor = 0,
		speedCeil = 200,
		accelThresh = 2.5
	) {
		this.warmController?.abort();
		const ctrl = new AbortController();
		this.warmController = ctrl;
		const signal = ctrl.signal;

		let ordered: number[];
		if (customOrder) {
			ordered = customOrder;
		} else {
			ordered = [currentBin];
			for (let d = 1; ordered.length < maxBin + 1; d++) {
				const hi = currentBin + d;
				const lo = currentBin - d;
				if (hi <= maxBin) ordered.push(hi);
				if (lo >= 0) ordered.push(lo);
			}
		}

		for (const bin of ordered) {
			const urls = buildTileUrls([bin], tiles, collapse, speedFloor, speedCeil, accelThresh);
			if (urls.length === 0) {
				if (!signal.aborted) this.onBinLoaded?.(bin);
				continue;
			}
			this._fetchBatch(urls, signal, bin, false);
		}
	}
}

/** The tiles one step around these, of the same zoom, without them: across the date line, not past a pole. */
export function ringOf(tiles: TileIndex[]): TileIndex[] {
	const key = ({ z, x, y }: TileIndex) => `${z}/${x}/${y}`;
	const own = new Set(tiles.map(key));
	const ring = new Map<string, TileIndex>();
	for (const { z, x, y } of tiles) {
		const side = 2 ** z;
		for (const dx of [-1, 0, 1]) {
			for (const dy of [-1, 0, 1]) {
				const t = { z, x: (((x + dx) % side) + side) % side, y: y + dy };
				if (t.y >= 0 && t.y < side && !own.has(key(t))) ring.set(key(t), t);
			}
		}
	}
	return [...ring.values()];
}

/**
 * The query of an /api/h3-cells tile for one time bin and filter set. The
 * layer's URL template and every prefetched URL are built from it: the cache
 * is keyed by the full URL string, so any drift (order, presence) is a silent miss.
 */
export function cellsQuery(
	bin: number,
	collapse: 'none' | 'day' | 'all',
	speedFloor = 0,
	speedCeil = 200,
	accelThresh = 2.5
): string {
	let q = `?time_bin=${bin}`;
	if (collapse !== 'none') q += `&collapse=${collapse}`;
	if (speedFloor > 0 || speedCeil < 200) q += `&speed_floor=${speedFloor}&speed_ceil=${speedCeil}`;
	if (accelThresh !== 2.5) q += `&accel_thresh=${accelThresh}`;
	return q;
}

/** Tile URLs for the given time bins and DECK tile indices (cellsQuery). */
export function buildTileUrls(
	bins: number[],
	tiles: TileIndex[],
	collapse: 'none' | 'day' | 'all',
	speedFloor = 0,
	speedCeil = 200,
	accelThresh = 2.5
): string[] {
	return bins.flatMap((b) => {
		const q = cellsQuery(b, collapse, speedFloor, speedCeil, accelThresh);
		return tiles.map(({ z, x, y }) => `/api/h3-cells/${z}/${x}/${y}${q}`);
	});
}
