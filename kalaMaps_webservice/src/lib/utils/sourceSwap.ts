import type maplibregl from 'maplibre-gl';
import { FADE, VIEW_CAP_MS, fadePaint, fadeTo } from '$lib/utils/fade';

type Paint = Record<string, unknown>;

export type SwapMap = Pick<
	maplibregl.Map,
	| 'addSource'
	| 'removeSource'
	| 'getSource'
	| 'addLayer'
	| 'removeLayer'
	| 'getLayer'
	| 'setPaintProperty'
	| 'getPaintProperty'
	| 'isSourceLoaded'
	| 'on'
	| 'off'
>;

export interface SourceSwapOptions {
	/** Prefix of the source and layer ids; each URL gets `${id}-${n}`. */
	id: string;
	/** The layer without id, source and paint. */
	layer: { type: maplibregl.LayerSpecification['type']; 'source-layer'?: string };
	paint: Paint;
	/** The paint property that hides the incoming layer, e.g. 'heatmap-opacity'. */
	opacity: string;
	minzoom?: number;
	maxzoom?: number;
	/**
	 * Tiles of the rounded zoom, as deck.gl asks; MapLibre floors it for vector sources. It takes no such
	 * setting for them when the source is made, and reads the source's at every use.
	 */
	roundZoom?: boolean;
	/** The layer each one goes under; undefined: on top. */
	before?: string;
	/** Called when a layer starts or stops being shown. */
	onshown?: (shown: boolean) => void;
}

export interface SourceSwap {
	/** The tile URL to show; '' fades the layer out (fade.ts) and removes it. */
	set(url: string): void;
	/** The layer being shown; null while there is none. */
	readonly shown: string | null;
	/** Whether the newest URL's layer waits for tiles of the view. */
	readonly loading: boolean;
	paint(p: Paint): void;
	destroy(): void;
}

interface Slot {
	id: string;
	url: string;
}

/**
 * A vector tile layer whose URL changes, double-buffered. setTiles clears every
 * tile at once (VectorTileSource.load -> clearTiles, maplibre 3.6), so the layer
 * draws nothing until the new tiles arrive. Here each URL loads under a hidden
 * layer, which replaces the shown one at once when its source has loaded, or after
 * VIEW_CAP_MS. With none shown there is nothing to keep: the layer shows at once
 * and fills tile by tile.
 */
export function createSourceSwap(map: SwapMap, o: SourceSwapOptions): SourceSwap {
	let n = 0;
	let shown: Slot | null = null;
	let pending: Slot | null = null;
	/** Ends the wait for the pending layer's view. */
	let cap: ReturnType<typeof setTimeout> | null = null;
	/** The layer fading out after set(''), removed after the fade or when a new one shows. */
	let leaving: { slot: Slot; timer: ReturnType<typeof setTimeout> } | null = null;
	let paint = o.paint;

	function add(url: string): Slot {
		const s = { id: `${o.id}-${++n}`, url };
		map.addSource(s.id, {
			type: 'vector',
			tiles: [url],
			minzoom: o.minzoom ?? 0,
			maxzoom: o.maxzoom ?? 22
		});
		// Before the map's next picture, which asks for the first tile.
		if (o.roundZoom) (map.getSource(s.id) as unknown as { roundZoom: boolean }).roundZoom = true;
		map.addLayer(
			{
				...o.layer,
				id: s.id,
				source: s.id,
				paint: {
					...paint,
					...fadePaint(o.opacity, 0)
				}
			} as maplibregl.LayerSpecification,
			o.before
		);
		return s;
	}

	function drop(s: Slot | null): void {
		if (!s) return;
		if (map.getLayer(s.id)) map.removeLayer(s.id);
		if (map.getSource(s.id)) map.removeSource(s.id);
	}

	// Removing a source fires sourcedata at once, which runs settle in the middle of the caller:
	// the slots are updated before any map call.
	function dropLeaving(): void {
		if (!leaving) return;
		const { slot, timer } = leaving;
		leaving = null;
		clearTimeout(timer);
		drop(slot);
	}

	function uncap(): void {
		if (cap) clearTimeout(cap);
		cap = null;
	}

	function show(next: Slot): void {
		uncap();
		const old = shown;
		pending = null;
		shown = next;
		map.setPaintProperty(next.id, o.opacity, paint[o.opacity] ?? 1);
		drop(old);
		dropLeaving();
		o.onshown?.(true);
	}

	function settle(): void {
		if (pending && map.isSourceLoaded(pending.id)) show(pending);
	}
	map.on('sourcedata', settle);
	map.on('idle', settle);

	return {
		get shown() {
			return shown?.id ?? null;
		},
		get loading() {
			const s = pending ?? shown;
			return !!s && !map.isSourceLoaded(s.id);
		},
		set(url) {
			if (url === (pending ?? shown)?.url) return;
			const stale = pending;
			pending = null;
			uncap();
			drop(stale);
			if (url === shown?.url) return;
			if (url && !shown) {
				show(add(url));
			} else if (url) {
				const next = add(url);
				pending = next;
				cap = setTimeout(() => show(next), VIEW_CAP_MS);
			} else if (shown) {
				dropLeaving();
				fadeTo(map, shown.id, 0);
				leaving = { slot: shown, timer: setTimeout(dropLeaving, FADE.ms) };
				shown = null;
				o.onshown?.(false);
			}
		},
		paint(p) {
			paint = p;
			for (const s of [shown, pending]) {
				if (!s) continue;
				for (const [k, v] of Object.entries(p))
					if (!(s === pending && k === o.opacity)) map.setPaintProperty(s.id, k, v);
			}
		},
		destroy() {
			map.off('sourcedata', settle);
			map.off('idle', settle);
			uncap();
			const slots = [pending, shown];
			pending = shown = null;
			slots.forEach(drop);
			dropLeaving();
		}
	};
}
