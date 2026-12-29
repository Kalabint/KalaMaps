/**
 * The fog of war: a MapLibre heatmap over the track tiles that only counts, and
 * the cover over the ground that its density opens (fogCover.ts).
 */
import type maplibregl from 'maplibre-gl';
import { createSourceSwap } from '$lib/utils/sourceSwap';
import { mountCover, type Cover, type CoverLook, type Ground } from '$lib/utils/fogCover';

export interface FogSettings extends CoverLook {
	/** [zoom, radius px] stops, interpolated exponentially (base 2) between them. */
	radius: [number, number][];
	intensity: number;
}

export const FOG_DEFAULTS: FogSettings = {
	radius: [
		[4, 15],
		[8, 31],
		[12, 50],
		[16, 118],
		[20, 320]
	],
	intensity: 1,
	thick: 0.95,
	clearAt: 0.9,
	swell: 260,
	edge: 34,
	lift: 0.9
};

/** The density alone: the heatmap's own colours stay out of sight, fogCover.ts reads what it counted. */
export function fogPaint(s: FogSettings): Record<string, unknown> {
	return {
		'heatmap-weight': 1,
		'heatmap-intensity': s.intensity,
		'heatmap-radius': ['interpolate', ['exponential', 2], ['zoom'], ...s.radius.flat()],
		'heatmap-color': [
			'interpolate',
			['linear'],
			['heatmap-density'],
			0,
			'rgba(0, 0, 0, 0)',
			1,
			'rgba(0, 0, 0, 0)'
		],
		'heatmap-opacity': 1
	};
}

/** The track tiles' MVT layer (queries/mvt.ts). */
const SOURCE_LAYER = 'base_features';
const COVER = 'fog-cover';

export interface Fog {
	/** The track tile URL that opens the fog; '' closes it. */
	set(url: string): void;
	paint(s: FogSettings): void;
	/** Takes the cover and the heatmap off at once. */
	destroy(): void;
}

/**
 * Puts the fog on a map. The layers go in as soon as the style takes them: at
 * once, else on style.load (before any basemap tile draws). getStyle is
 * undefined until then; isStyleLoaded is also false while any tile is arriving,
 * and `idle` then comes seconds late. `set` and `paint` before that are kept and
 * applied then. A map still loading has the fog from its first picture.
 */
export function mountFog(m: maplibregl.Map, initial: FogSettings, ground: Ground): Fog {
	let settings = initial;
	let url = '';
	let swap: ReturnType<typeof createSourceSwap> | null = null;
	let cover: Cover | null = null;
	const ready = () => {
		if (swap || !m.getStyle()) return;
		m.off('style.load', ready);
		cover = mountCover(m, COVER, { look: settings, ground, atOnce: !m.areTilesLoaded() });
		swap = createSourceSwap(m, {
			id: 'fog',
			layer: { type: 'heatmap', 'source-layer': SOURCE_LAYER },
			paint: fogPaint(settings),
			opacity: 'heatmap-opacity',
			maxzoom: 19,
			before: COVER,
			onshown: () => cover?.open(swap?.shown ?? null)
		});
		swap.set(url);
	};
	m.on('style.load', ready);
	ready();
	return {
		set(u) {
			url = u;
			swap?.set(url);
		},
		paint(s) {
			settings = s;
			swap?.paint(fogPaint(s));
			cover?.look(s);
		},
		destroy() {
			m.off('style.load', ready);
			swap?.destroy();
			swap = null;
			cover?.destroy();
			cover = null;
		}
	};
}
