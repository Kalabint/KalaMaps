import { tileXY } from './tileUtils';
import { tileParseCache, snapZoomFromBreakpoints } from './tileCache';
import type { ResolutionBreakpoint } from './tileCache';
import type maplibregl from 'maplibre-gl';

export type { ResolutionBreakpoint };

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
 * Every successful fetch is parsed and stored in tileParseCache so that
 * DeckGL's getTileData override can serve the data instantly without a
 * re-fetch or re-parse on bin change.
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
		tiles: [number, number][],
		z: number,
		collapse: 'none' | 'day',
		dirBin: number | null,
		customOrder?: number[],
		breakpoints?: ResolutionBreakpoint[],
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
			// BUG FIX: the warm loop used to omit the slider params, so warmed cache
			// entries never matched foreground URLs when sliders were off-default.
			const urls = buildTileUrls(
				[bin],
				tiles,
				z,
				collapse,
				dirBin,
				breakpoints,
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
 * Build tile URLs for the given time bins, tile coords, zoom, and filter params.
 *
 * When breakpoints are provided the zoom is snapped to the band's canonical
 * (lowest) zoom level and tile x/y are mapped to the parent tile.  Multiple
 * viewport tiles within the same resolution band collapse to the same URL so
 * the browser HTTP cache and tileParseCache both deduplicate automatically.
 */
export function buildTileUrls(
	bins: number[],
	tiles: [number, number][],
	z: number,
	collapse: 'none' | 'day' | 'all',
	directionBin: number | null,
	breakpoints?: ResolutionBreakpoint[],
	speedFloor = 0,
	speedCeil = 200,
	accelThresh = 2.5
): string[] {
	const colStr = collapse !== 'none' ? `&collapse=${collapse}` : '';
	const dirStr = directionBin !== null ? `&direction_bin=${directionBin}` : '';
	const floorStr =
		speedFloor > 0 || speedCeil < 200 ? `&speed_floor=${speedFloor}&speed_ceil=${speedCeil}` : '';
	const threshStr = accelThresh !== 2.5 ? `&accel_thresh=${accelThresh}` : '';

	// Compute the set of (snapped) parent tile coords, deduplicated.
	let parentTiles: [number, number, number][]; // [sz, sx, sy]

	if (breakpoints && breakpoints.length > 0) {
		const sz = snapZoomFromBreakpoints(z, breakpoints);
		const scale = Math.pow(2, z - sz);
		const seen = new Set<string>();
		parentTiles = [];
		for (const [tx, ty] of tiles) {
			const sx = Math.floor(tx / scale);
			const sy = Math.floor(ty / scale);
			const key = `${sx},${sy}`;
			if (!seen.has(key)) {
				seen.add(key);
				parentTiles.push([sz, sx, sy]);
			}
		}
	} else {
		parentTiles = tiles.map(([tx, ty]) => [z, tx, ty]);
	}

	return bins.flatMap((b) =>
		parentTiles.map(
			([sz, sx, sy]) =>
				`/api/h3-cells/${sz}/${sx}/${sy}?time_bin=${b}${colStr}${dirStr}${floorStr}${threshStr}`
		)
	);
}

/** 3×3 grid of tile coords centred on the map's current centre. */
export function viewportCenterTiles(map: maplibregl.Map, z: number): [number, number][] {
	const [cx, cy] = tileXY(map.getCenter().lng, map.getCenter().lat, z);
	const tiles: [number, number][] = [];
	for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) tiles.push([cx + dx, cy + dy]);
	return tiles;
}

/** All tiles visible in the current map viewport. */
export function viewportAllTiles(map: maplibregl.Map, z: number): [number, number][] {
	const bounds = map.getBounds();
	const [x0, y0] = tileXY(bounds.getWest(), bounds.getNorth(), z);
	const [x1, y1] = tileXY(bounds.getEast(), bounds.getSouth(), z);
	const tiles: [number, number][] = [];
	for (let tx = x0; tx <= x1; tx++) for (let ty = y0; ty <= y1; ty++) tiles.push([tx, ty]);
	return tiles;
}
