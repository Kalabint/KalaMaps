import type maplibregl from 'maplibre-gl';

/**
 * A map that records what is on it; `styleLoaded` gates addLayer as MapLibre
 * does. A source is an object with setTiles, which records the tile URLs.
 */
export function fakeMap(styleLoaded: boolean) {
	const layers = new Map<string, Record<string, unknown>>();
	const sources = new Map<string, { tiles: string[]; setTiles: (t: string[]) => void }>();
	const handlers = new Map<string, ((e?: unknown) => void)[]>();
	const map = {
		addSource: (id: string, spec: { tiles?: string[] }) => {
			const src = { tiles: spec?.tiles ?? [], setTiles: (t: string[]) => (src.tiles = t) };
			sources.set(id, src);
		},
		removeSource: (id: string) => sources.delete(id),
		getSource: (id: string) => sources.get(id),
		addLayer: (spec: { id: string; paint?: Record<string, unknown> }) => {
			if (!styleLoaded) throw new Error('Style is not done loading');
			layers.set(spec.id, { ...spec.paint });
		},
		removeLayer: (id: string) => layers.delete(id),
		getLayer: (id: string) => layers.get(id),
		setPaintProperty: (id: string, k: string, v: unknown) => (layers.get(id)![k] = v),
		setLayoutProperty: (id: string, k: string, v: unknown) => {
			if (layers.has(id)) layers.get(id)![`layout:${k}`] = v;
		},
		getStyle: () => (styleLoaded ? {} : undefined),
		isSourceLoaded: () => false,
		getZoom: () => 12,
		on: (ev: string, fn: () => void) => handlers.set(ev, [...(handlers.get(ev) ?? []), fn]),
		off: (ev: string, fn: () => void) =>
			handlers.set(ev, (handlers.get(ev) ?? []).filter((h) => h !== fn))
	};
	return {
		map: map as unknown as maplibregl.Map,
		layers,
		sources,
		fire(ev: string, e?: unknown) {
			if (ev === 'style.load') styleLoaded = true;
			for (const fn of [...(handlers.get(ev) ?? [])]) fn(e);
		},
		listeners: () => [...handlers.values()].reduce((n, l) => n + l.length, 0)
	};
}
