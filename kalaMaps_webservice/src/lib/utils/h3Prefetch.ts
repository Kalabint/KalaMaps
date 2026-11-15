import { tileParseCache, type TileIndex } from './tileCache';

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
 * Every successful fetch is parsed and stored in tileParseCache; DeckGL's
 * getTileData (DeckGLOverlay) serves bin changes from that cache. Tile indices
 * MUST come from currentDeckTiles() so warm URLs equal foreground URLs.
 */
export class PrefetchManager {
	private controllers = new Set<AbortController>();
	private timer: ReturnType<typeof setTimeout> | null = null;
	private warmController: AbortController | null = null;
	public pending = 0;
	private onPendingChange: ((n: number) => void) | null;
	private onBinLoaded: ((bin: number) => void) | null;

	constructor(onPendingChange?: (n: number) => void, onBinLoaded?: (bin: number) => void) {
		this.onPendingChange = onPendingChange ?? null;
		this.onBinLoaded = onBinLoaded ?? null;
	}

	private notify() {
		this.onPendingChange?.(this.pending);
	}

	/** Abort everything — call on mode/direction/major context changes. */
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
	 * Fetch a batch of URLs, parse each response, and store in tileParseCache.
	 * When ALL urls in the batch complete (and signal was not aborted), fires
	 * onBinLoaded(bin).
	 */
	fetch(urls: string[], signal: AbortSignal, bin?: number) {
		this._fetchBatch(urls, signal, bin, true);
	}

	/** Shared fetch->parse->cache loop for fetch() and startWarm(). trackPending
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
			// Already warmed (e.g. deck itself fetched it) — skip the network.
			if (tileParseCache.has(u)) {
				if (trackPending) {
					this.pending = Math.max(0, this.pending - 1);
					this.notify();
				}
				remaining--;
				if (remaining === 0 && bin !== undefined && !signal.aborted) this.onBinLoaded?.(bin);
				continue;
			}
			globalThis
				.fetch(u, { method: 'GET', credentials: 'include', signal })
				.then(async (resp) => {
					if (!signal.aborted && resp.ok) {
						const data = await resp.json();
						tileParseCache.set(u, data);
					}
				})
				.catch(() => {})
				.finally(() => {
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
		dirBin: number | null,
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
			const urls = buildTileUrls(
				[bin],
				tiles,
				collapse,
				dirBin,
				speedFloor,
				speedCeil,
				accelThresh
			);
			if (urls.length === 0) {
				if (!signal.aborted) this.onBinLoaded?.(bin);
				continue;
			}
			this._fetchBatch(urls, signal, bin, false);
		}
	}
}

/**
 * The query of an /api/h3-cells tile for one time bin and filter set. The
 * layer's URL template and every prefetched URL are built from it: the cache
 * is keyed by the full URL string, so any drift (order, presence) is a silent miss.
 */
export function cellsQuery(
	bin: number,
	collapse: 'none' | 'day' | 'all',
	directionBin: number | null,
	speedFloor = 0,
	speedCeil = 200,
	accelThresh = 2.5
): string {
	let q = `?time_bin=${bin}`;
	if (collapse !== 'none') q += `&collapse=${collapse}`;
	if (directionBin !== null) q += `&direction_bin=${directionBin}`;
	if (speedFloor > 0 || speedCeil < 200) q += `&speed_floor=${speedFloor}&speed_ceil=${speedCeil}`;
	if (accelThresh !== 2.5) q += `&accel_thresh=${accelThresh}`;
	return q;
}

/** Tile URLs for the given time bins and DECK tile indices (cellsQuery). */
export function buildTileUrls(
	bins: number[],
	tiles: TileIndex[],
	collapse: 'none' | 'day' | 'all',
	directionBin: number | null,
	speedFloor = 0,
	speedCeil = 200,
	accelThresh = 2.5
): string[] {
	return bins.flatMap((b) => {
		const q = cellsQuery(b, collapse, directionBin, speedFloor, speedCeil, accelThresh);
		return tiles.map(({ z, x, y }) => `/api/h3-cells/${z}/${x}/${y}${q}`);
	});
}
