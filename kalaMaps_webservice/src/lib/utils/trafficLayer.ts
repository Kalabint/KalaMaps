/**
 * Traffic map: the fleet-wide H3 cell statistics (/api/h3-cells, device-blind)
 * as one deck.gl layer on the map, with its time player, the warm-up of the
 * other time bins, and the cell inspector's hover and pin.
 *
 * mountTraffic draws nothing itself: it hands its layer config out (onlayers)
 * and MapWorkspace puts it in the map's one deck overlay. The cells answer
 * their own hover and click (the layer's onHover/onClick); a click on a cell is
 * handled there and goes no further, so it neither sets a route point nor
 * opens a trip. While a mode holds the click MapWorkspace makes the layer
 * unpickable, and the hover card is dropped.
 *
 * The filters are the h3HeatmapStore stores, which outlive the overlay.
 */
import { derived, get, type Unsubscriber } from 'svelte/store';
import { turboColor } from '$lib/utils/colormap';
import {
	PrefetchManager,
	buildTileUrls,
	cellsQuery,
	ringOf,
	type TileIndex
} from '$lib/utils/h3Prefetch';
import { currentDeckTiles } from '$lib/utils/tileCache';
import { sameSizeRefinement } from '$lib/utils/sameSizeRefinement';
import { mapClickHeld } from '$lib/stores/ui';
import {
	accelThresh,
	collapseMode,
	colorMode,
	extruded,
	selectedTimeBin,
	speedCeil,
	speedFloor,
	trafficShow,
	type CollapseMode,
	type ColorMode,
	type TrafficShow
} from '$lib/stores/h3HeatmapStore';
import { mountFlow, type Flow, type FlowMap, type FlowState } from '$lib/utils/flow/flowLayer';
import {
	dirResolution,
	type CellScalars,
	type DirBin
} from '$lib/components/insights/cellInspector';

/** The layer's id in the deck overlay. */
export const TRAFFIC_LAYER = 'h3-heatmap';

export type DirState = DirBin[] | 'loading' | 'unavailable' | null;

export interface TrafficState {
	/** Per time bin of the aggregate, whether the viewport's tiles for it are cached; empty under All. */
	loaded: boolean[];
	/** Foreground prefetch requests in flight. */
	prefetching: number;
	playing: boolean;
	hover: CellScalars | null;
	hoverDir: DirState;
	pinned: CellScalars | null;
	pinnedDir: DirState;
	/** The Flow view's state; null while the cells are shown. */
	flow: FlowState | null;
}

export interface Traffic {
	togglePlay(): void;
	unpin(): void;
	destroy(): void;
}

interface Filters {
	bin: number;
	collapse: CollapseMode;
	color: ColorMode;
	extruded: boolean;
	floor: number;
	ceil: number;
	thresh: number;
	show: TrafficShow;
}

const filters = derived(
	[
		selectedTimeBin,
		collapseMode,
		colorMode,
		extruded,
		speedFloor,
		speedCeil,
		accelThresh,
		trafficShow
	],
	([bin, collapse, color, ext, floor, ceil, thresh, show]): Filters => ({
		bin,
		collapse,
		color,
		extruded: ext,
		floor,
		ceil,
		thresh,
		show
	})
);

/** The colour scale's top label for a colour mode. */
/** What the active colour mode measures, with its unit: the legend's second title. */
export function legendMeasure(color: ColorMode): string {
	if (color === 'density') return 'Density (fixes per cell)';
	if (color === 'spread') return 'Spread P90−P50 (km/h)';
	if (color === 'brake') return 'Braking (share of time)';
	if (color === 'accel') return 'Accel (share of time)';
	return 'Speed P50 (km/h)';
}

export function legendMax(color: ColorMode, thresh: number): string {
	if (color === 'density') return '1000+';
	if (color === 'spread') return '60+ km/h range';
	if (color === 'brake') return `3%+ time < −${thresh} m/s²`;
	if (color === 'accel') return `3%+ time > +${thresh} m/s²`;
	return '200+ km/h';
}

/**
 * Week-mode bin order: all 7 days at the selected hour first, then spread
 * outward symmetrically (±1h all days, ±2h all days, …), so the visible hour
 * column loads before the others.
 */
export function weekWarmOrder(h: number): number[] {
	const seen = new Set<number>();
	const order: number[] = [];
	for (let dh = 0; dh < 24; dh++) {
		for (const offset of dh === 0 ? [0] : [dh, -dh]) {
			const hh = (((h + offset) % 24) + 24) % 24;
			for (let d = 0; d < 7; d++) {
				const bin = d * 24 + hh;
				if (!seen.has(bin)) {
					seen.add(bin);
					order.push(bin);
				}
			}
		}
	}
	return order;
}

/** The bin the player shows after `bin`: the next day at the same hour (Week), else the next hour. */
export function nextPlayBin(bin: number, collapse: 'none' | 'day'): number {
	if (collapse === 'none') return ((Math.floor(bin / 24) + 1) % 7) * 24 + (bin % 24);
	return bin >= 23 ? 0 : bin + 1;
}

/** The fill colour of a cell, 0..1 on the turbo ramp per colour mode. */
function fillOf(color: ColorMode): (d: CellScalars) => number[] {
	return (d) => {
		let t: number;
		if (color === 'density') {
			// n = pruned bead count
			t = Math.min((d.n ?? 0) / 1000, 1);
		} else if (color === 'spread') {
			t = Math.min(((d.p90 ?? 0) - (d.p50 ?? 0)) / 60, 1);
		} else if (color === 'brake' || color === 'accel') {
			// Symmetric hard-event time shares from the signed accel tdigest:
			// brake = share below -2.5 m/s², accel = share above +2.5. Measured to
			// balance (medians 0.48%/0.38%, p99 3.1%/2.4%) → one common 3% cap, and a
			// sqrt ramp because the signal is a sparse tail (~80% of cells zero).
			const share = color === 'brake' ? (d.brake_share ?? 0) : (d.accel_share ?? 0);
			t = Math.sqrt(Math.min(share / 0.03, 1));
		} else {
			t = Math.min((d.p50 ?? 0) / 200, 1);
		}
		return turboColor(t);
	};
}

type MapEvents = FlowMap;

/**
 * Puts the Traffic map on a map. `onlayers` gets the deck layer config each
 * time a filter changes; `onstate` the player, warm-up and inspector state,
 * at most once a frame.
 */
export function mountTraffic(
	m: MapEvents,
	h3Mode: 'heavy' | 'light',
	onlayers: (configs: unknown[]) => void,
	onstate: (s: TrafficState) => void
): Traffic {
	let gone = false;
	const state: TrafficState = {
		loaded: [],
		prefetching: 0,
		playing: false,
		hover: null,
		hoverDir: null,
		pinned: null,
		pinnedDir: null,
		flow: null
	};
	let frame: number | null = null;
	const emit = () => {
		if (gone || frame !== null) return;
		frame = requestAnimationFrame(() => {
			frame = null;
			if (!gone) onstate({ ...state, loaded: [...state.loaded] });
		});
	};

	const prefetcher = new PrefetchManager(
		(n) => {
			state.prefetching = n;
			emit();
		},
		(bin) => {
			if (state.loaded[bin] || bin >= state.loaded.length) return;
			state.loaded[bin] = true;
			emit();
		}
	);

	// ── Player ──────────────────────────────────────────────────────────────
	// Render-gate: deck reports the current bin's tiles loaded via
	// onViewportLoad; a fixed interval outran the layer rebuild and bins never
	// painted. The rAF hop guarantees at least one presented frame per bin.
	let binRendered = true;
	const onViewportLoad = (tiles: { index: TileIndex }[]) => {
		view = tiles.map((t) => t.index);
		stockRing();
		requestAnimationFrame(() => {
			binRendered = true;
		});
	};

	// ── The ring around the view ────────────────────────────────────────────
	// Once the view is in, one tile further each way is taken into stock, so a slow drag finds
	// its cells there. Not while the player runs: every hour would want a ring of its own.
	let view: TileIndex[] = [];
	function stockRing(): void {
		if (gone || state.playing || !view.length) return;
		const f = get(filters);
		if (f.show === 'flow') return;
		prefetcher.stock(buildTileUrls([f.bin], ringOf(view), f.collapse, f.floor, f.ceil, f.thresh));
	}
	let playTimer: ReturnType<typeof setInterval> | null = null;

	function stopPlay(): void {
		if (playTimer) clearInterval(playTimer);
		playTimer = null;
		if (state.playing) {
			state.playing = false;
			stockRing();
			emit();
		}
	}

	function startPlay(): void {
		const collapse = get(collapseMode);
		if (collapse === 'all') return;
		state.playing = true;
		prefetcher.dropStock();
		binRendered = true;
		// Week steps through the days (7) at the hour shown, gated on the previous one being painted.
		playTimer = setInterval(
			() => {
				if (!binRendered) return;
				const next = nextPlayBin(get(selectedTimeBin), collapse);
				if (!state.loaded.length || state.loaded[next]) {
					binRendered = false;
					selectedTimeBin.set(next);
				}
			},
			collapse === 'none' ? 500 : 150
		);
		emit();
	}

	// ── Warm-up of the other bins ───────────────────────────────────────────
	let warmKey: string | null = null;
	let warmRetry: ReturnType<typeof setTimeout> | null = null;

	function resetLoaded(total: number): void {
		state.loaded = new Array(total).fill(false);
		emit();
	}

	/** Warms every bin of the aggregate for the tiles deck asked for; again only when the aggregate changed, unless forced. */
	function restartWarm(force = false): void {
		if (gone) return;
		const f = get(filters);
		if (f.show === 'flow') return;
		const key = f.collapse;
		if (!force && key === warmKey) return;
		warmKey = key;
		if (warmRetry) clearTimeout(warmRetry);
		warmRetry = null;
		prefetcher.cancel();
		stopPlay();
		if (f.collapse === 'all') return resetLoaded(0);
		// Warm EXACTLY the tiles deck requested (currentDeckTiles); right after
		// mounting deck has not fetched yet: retry until its indices exist.
		const tiles = currentDeckTiles();
		if (tiles.length === 0) {
			warmKey = null;
			warmRetry = setTimeout(() => restartWarm(), 600);
			return;
		}
		const maxBin = f.collapse === 'day' ? 23 : 167;
		resetLoaded(maxBin + 1);
		const order = f.collapse === 'none' ? weekWarmOrder(f.bin % 24) : undefined;
		prefetcher.startWarm(f.bin, maxBin, tiles, f.collapse, order, f.floor, f.ceil, f.thresh);
	}

	function prefetchTimeBins(f: Filters): void {
		if (f.collapse === 'all' || f.show === 'flow') return;
		const maxBin = f.collapse === 'day' ? 23 : 167;
		const wrap = (b: number) => ((b % (maxBin + 1)) + maxBin + 1) % (maxBin + 1);
		const fetchAt = (offsets: number[], signal: AbortSignal) => {
			const tiles = currentDeckTiles();
			for (const d of offsets) {
				const b = wrap(f.bin + d);
				prefetcher.fetch(
					buildTileUrls([b], tiles, f.collapse, f.floor, f.ceil, f.thresh),
					signal,
					b
				);
			}
		};
		prefetcher.schedule(200, (signal) => {
			if (gone) return;
			fetchAt([-4, -3, -2, -1, 1, 2, 3, 4], signal);
			const later = () => !signal.aborted && fetchAt([-8, -7, -6, -5, 5, 6, 7, 8], signal);
			if ('requestIdleCallback' in window) window.requestIdleCallback(later);
			else later();
		});
	}

	// Deck fetches (and caches) the new viewport's current-bin tiles itself via
	// getTileData; only the OTHER bins need warming again after the move settles.
	let viewportTimer: ReturnType<typeof setTimeout> | null = null;
	const onViewportMoved = () => {
		if (get(collapseMode) === 'all' || get(trafficShow) === 'flow') return;
		if (viewportTimer) clearTimeout(viewportTimer);
		viewportTimer = setTimeout(() => {
			viewportTimer = null;
			if (get(collapseMode) !== 'all') restartWarm(true);
		}, 400);
	};
	m.on('moveend', onViewportMoved);
	m.on('zoomend', onViewportMoved);

	// ── Cell inspector ──────────────────────────────────────────────────────
	// Hover shows a live card (desktop only: touch never hovers); click/tap
	// PINS a second card so pinned-vs-hover comparison works. Scalars ride the
	// picked tile datum; the windrose (12 direction bins) is fetched per cell,
	// all-time, only stored at r10/r12 (zoom ≥ 10).
	const dirCache = new Map<string, DirBin[]>();
	let hoverDirTimer: ReturnType<typeof setTimeout> | null = null;

	async function fetchDirBins(h3Index: string, res: 10 | 12): Promise<DirBin[]> {
		try {
			const r = await fetch(`/api/h3-cell-dir?h3=${h3Index}&resolution=${res}`);
			if (!r.ok) return [];
			const bins = (await r.json()) as DirBin[];
			if (dirCache.size > 300) dirCache.clear();
			dirCache.set(h3Index, bins);
			return bins;
		} catch {
			return []; // errors show "no direction data", uncached so a retry can heal
		}
	}

	// debounceMs > 0 = hover path: don't fetch until the cursor rests on the cell.
	function resolveDir(
		h3Index: string,
		apply: (v: DirState) => void,
		stillCurrent: () => boolean,
		debounceMs = 0
	): void {
		const res = dirResolution(h3Index);
		if (res === null) return apply('unavailable');
		const cached = dirCache.get(h3Index);
		if (cached) return apply(cached);
		apply('loading');
		const run = () => fetchDirBins(h3Index, res).then((b) => !gone && stillCurrent() && apply(b));
		if (debounceMs > 0) hoverDirTimer = setTimeout(run, debounceMs);
		else void run();
	}

	function clearHover(): void {
		if (hoverDirTimer) clearTimeout(hoverDirTimer);
		hoverDirTimer = null;
		if (state.hover === null) return;
		state.hover = null;
		state.hoverDir = null;
		emit();
	}

	const onHover = (info: { object?: CellScalars }) => {
		const obj = info?.object;
		if (!obj || typeof obj.h3_index !== 'string') return clearHover();
		if (state.hover?.h3_index === obj.h3_index) return;
		if (hoverDirTimer) clearTimeout(hoverDirTimer);
		state.hover = obj;
		const h3Index = obj.h3_index;
		resolveDir(
			h3Index,
			(v) => {
				state.hoverDir = v;
				emit();
			},
			() => state.hover?.h3_index === h3Index,
			250
		);
		emit();
	};

	function unpin(): void {
		state.pinned = null;
		state.pinnedDir = null;
		emit();
	}

	/** Pins the cell (again: unpins it). Returns true: handled, so deck's map click does not see it. */
	const onClick = (info: { object?: CellScalars }) => {
		const obj = info?.object;
		if (!obj || typeof obj.h3_index !== 'string') return false;
		if (state.pinned?.h3_index === obj.h3_index) {
			unpin();
			return true;
		}
		state.pinned = obj;
		const h3Index = obj.h3_index;
		resolveDir(
			h3Index,
			(v) => {
				state.pinnedDir = v;
				emit();
			},
			() => state.pinned?.h3_index === h3Index
		);
		emit();
		return true;
	};

	// ── The layer ───────────────────────────────────────────────────────────
	const refinement = sameSizeRefinement();

	function layerConfig(f: Filters) {
		return {
			id: TRAFFIC_LAYER,
			type: 'TiledH3HexagonLayer',
			visible: true,
			pickable: true,
			props: {
				data: `/api/h3-cells/{z}/{x}/{y}${cellsQuery(f.bin, f.collapse, f.floor, f.ceil, f.thresh)}`,
				onViewportLoad,
				refinementStrategy: refinement,
				onHover,
				onClick,
				getFillColor: fillOf(f.color),
				extruded: f.extruded,
				// height = sqrt(occupancy seconds): keeps ordering but compresses the top so
				// dwell cells (parking, 10^6 s) don't spike to space. Floor of 2:
				// near-zero extrusions z-fight the interleaved basemap and vanish (a
				// single 2s pass has occ<1s; those cells rendered as holes in the trail).
				getElevation: (d: CellScalars) => Math.max(2, Math.sqrt(d.occ ?? 0)),
				elevationScale: f.extruded ? 3 : 0,
				opacity: 0.7,
				autoHighlight: true,
				highlightColor: [255, 255, 255, 80]
			},
			updateTriggers: {
				getFillColor: [f.color],
				extruded: [f.extruded],
				elevationScale: [f.extruded]
			}
		};
	}

	// ── Flow ────────────────────────────────────────────────────────────────
	let flow: Flow | null = null;

	/** The flow in place of the cells; the player and the inspector belong to the cells. */
	function showFlow(f: Filters): void {
		if (!flow) {
			stopPlay();
			clearHover();
			unpin();
			if (warmRetry) clearTimeout(warmRetry);
			prefetcher.cancel();
			prefetcher.dropStock();
			warmKey = null;
			// The cells leave the map.
			onlayers([]);
			flow = mountFlow(m, (s) => {
				state.flow = s;
				emit();
			});
		}
		flow.setHour(f.collapse === 'all' ? null : f.bin % 24);
	}

	/** Returns whether there was a flow to end. */
	function endFlow(): boolean {
		if (!flow) return false;
		flow.destroy();
		flow = null;
		state.flow = null;
		emit();
		return true;
	}

	let prev: Filters | null = null;
	const unsubs: Unsubscriber[] = [
		filters.subscribe((f) => {
			// Week (exact hour-of-week) exists only in heavy ingest mode; the stores
			// outlive the overlay, so snap a Week left over from heavy to 24h avg.
			if (h3Mode !== 'heavy' && f.collapse === 'none') return collapseMode.set('day');
			if (f.collapse === 'day' && f.bin > 23) return selectedTimeBin.set(f.bin % 24);
			if (f.show === 'flow') {
				showFlow(f);
				prev = f;
				return;
			}
			const back = endFlow();
			onlayers([layerConfig(f)]);
			if (back) restartWarm(true);
			else if (prev) {
				if (f.collapse !== prev.collapse) stopPlay();
				if (f.collapse !== prev.collapse) restartWarm();
				if (f.bin !== prev.bin || f.collapse !== prev.collapse) prefetchTimeBins(f);
			}
			prev = f;
		}),
		mapClickHeld.subscribe((held) => held && clearHover())
	];
	// Retries until deck's first tiles are recorded.
	restartWarm(true);

	return {
		togglePlay() {
			if (state.playing) stopPlay();
			else startPlay();
		},
		unpin,
		destroy() {
			stopPlay();
			endFlow();
			gone = true;
			for (const u of unsubs) u();
			m.off('moveend', onViewportMoved);
			m.off('zoomend', onViewportMoved);
			for (const t of [warmRetry, viewportTimer, hoverDirTimer]) if (t) clearTimeout(t);
			if (frame !== null) cancelAnimationFrame(frame);
			prefetcher.cancel();
			prefetcher.dropStock();
		}
	};
}
