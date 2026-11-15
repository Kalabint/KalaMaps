/**
 * The fog-of-war layer: a MapLibre heatmap over the track tiles whose colour
 * ramp is a dark veil at zero density and clear from `clearAt` up.
 */
import type maplibregl from 'maplibre-gl';
import { createSourceSwap, type SwapMap } from '$lib/utils/sourceSwap';

export interface FogSettings {
	/** [zoom, radius px] stops, interpolated exponentially (base 2) between them. */
	radius: [number, number][];
	intensity: number;
	/** Veil opacity where nothing was recorded, 0..1. */
	veil: number;
	/** Heatmap density at which the veil is gone, 0..1. */
	clearAt: number;
}

export const FOG_DEFAULTS: FogSettings = {
	radius: [
		[4, 3],
		[8, 4],
		[12, 8],
		[16, 30],
		[20, 200]
	],
	intensity: 1,
	veil: 0.75,
	clearAt: 0.15
};

const VEIL_COLOUR = [12, 14, 22];
const VEIL_RGB = VEIL_COLOUR.join(', ');
/** The basemap's background colour (liberty, MAP_STYLE_URL): #f8f4f0. */
const BASEMAP_BG = [248, 244, 240];

/** Paint of the veil `background` layer: the heatmap's zero-density colour. */
export function veilPaint(s: FogSettings): Record<string, unknown> {
	return { 'background-color': `rgb(${VEIL_RGB})`, 'background-opacity': s.veil };
}

/** The veil over the basemap background, as a CSS colour. */
export function veilBackdrop(s: FogSettings): string {
	const c = VEIL_COLOUR.map((v, i) => Math.round(v * s.veil + BASEMAP_BG[i] * (1 - s.veil)));
	return `rgb(${c.join(', ')})`;
}

export function fogPaint(s: FogSettings): Record<string, unknown> {
	const clearAt = Math.min(Math.max(s.clearAt, 0.001), 0.999);
	return {
		'heatmap-weight': 1,
		'heatmap-intensity': s.intensity,
		'heatmap-radius': ['interpolate', ['exponential', 2], ['zoom'], ...s.radius.flat()],
		'heatmap-color': [
			'interpolate',
			['linear'],
			['heatmap-density'],
			0,
			`rgba(${VEIL_RGB}, ${s.veil})`,
			clearAt,
			`rgba(${VEIL_RGB}, 0)`,
			1,
			`rgba(${VEIL_RGB}, 0)`
		],
		'heatmap-opacity': 1
	};
}

/** The track tiles' MVT layer (queries/mvt.ts). */
const SOURCE_LAYER = 'base_features';
/** Full veil while no heatmap is shown: before the first tiles, and without devices.
 * A background layer has no source, so it draws with the style's first frame. */
export const VEIL = 'fog-veil';

export type FogMap = SwapMap & Pick<maplibregl.Map, 'setLayoutProperty'>;

export interface Fog {
	/** The track tile URL the fog is drawn from; '' leaves the full veil. */
	set(url: string): void;
	paint(s: FogSettings): void;
	/** Removes the veil, the heatmap layers and their sources. */
	destroy(): void;
}

/**
 * Puts the fog on a map. The layers go in as soon as the style takes them: at
 * once, else on style.load (before any basemap tile draws). Not isStyleLoaded,
 * which is also false while any tile is arriving, and `idle` then comes
 * seconds late. `set` and `paint` before that are kept and applied then.
 */
export function mountFog(m: FogMap, initial: FogSettings): Fog {
	let settings = initial;
	let url = '';
	let swap: ReturnType<typeof createSourceSwap> | null = null;
	const ready = () => {
		if (swap) return;
		try {
			m.addLayer({
				id: VEIL,
				type: 'background',
				paint: veilPaint(settings) as maplibregl.BackgroundLayerSpecification['paint']
			});
		} catch {
			return; // "Style is not done loading": style.load calls again
		}
		m.off('style.load', ready);
		swap = createSourceSwap(m, {
			id: 'fog',
			layer: { type: 'heatmap', 'source-layer': SOURCE_LAYER },
			paint: fogPaint(settings),
			opacity: 'heatmap-opacity',
			maxzoom: 19,
			onshown: (shown) => m.setLayoutProperty(VEIL, 'visibility', shown ? 'none' : 'visible')
		});
		swap.set(url);
	};
	m.on('style.load', ready);
	ready();
	return {
		set(u) {
			url = u;
			swap?.set(u);
		},
		paint(s) {
			settings = s;
			if (!swap) return;
			swap.paint(fogPaint(s));
			for (const [k, v] of Object.entries(veilPaint(s))) m.setPaintProperty(VEIL, k, v);
		},
		destroy() {
			m.off('style.load', ready);
			swap?.destroy();
			swap = null;
			if (m.getLayer(VEIL)) m.removeLayer(VEIL);
		}
	};
}
