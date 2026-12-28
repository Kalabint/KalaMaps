/**
 * The fog-of-war layer: a MapLibre heatmap over the track tiles whose colour
 * ramp is a dark veil at zero density and clear from `clearAt` up.
 */
import type maplibregl from 'maplibre-gl';
import { createSourceSwap, type SwapMap } from '$lib/utils/sourceSwap';
import { FADE } from '$lib/utils/fade';
import { DARK_RGB, type Darkening } from '$lib/utils/darkening';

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

/** What has been seen on the dark map: lifted a little, a veil alone does not part it there. */
const SEEN_ON_DARK = 'rgba(190, 204, 232, 0.16)'; // theme-lint: data colour (map paint)

export function fogPaint(s: FogSettings, onDark = false): Record<string, unknown> {
	const seen = onDark ? SEEN_ON_DARK : `rgba(${DARK_RGB}, 0)`;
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
			`rgba(${DARK_RGB}, ${s.veil})`,
			clearAt,
			seen,
			1,
			seen
		],
		'heatmap-opacity': 1
	};
}

/** The track tiles' MVT layer (queries/mvt.ts). */
const SOURCE_LAYER = 'base_features';
export type FogMap = SwapMap & Pick<maplibregl.Map, 'getStyle'>;

export interface Fog {
	/** The track tile URL the fog is drawn from; '' leaves the shared darkening alone. */
	set(url: string): void;
	paint(s: FogSettings): void;
	/** Removes the heatmap layers and their sources. */
	destroy(): void;
}

/**
 * Puts the fog on a map. The layers go in as soon as the style takes them: at
 * once, else on style.load (before any basemap tile draws). getStyle is
 * undefined until then; isStyleLoaded is also false while any tile is arriving,
 * and `idle` then comes seconds late. `set` and `paint` before that are kept and
 * applied then.
 *
 * The darkness is the map's (darkening.ts), not the fog's: until the heatmap
 * shows, the shared layer is the veil. Once it shows it covers that layer and
 * paints the same level itself, cleared along the tracks.
 */
export function mountFog(m: FogMap, initial: FogSettings, dark: Darkening): Fog {
	let settings = initial;
	let url = '';
	let swap: ReturnType<typeof createSourceSwap> | null = null;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let fadeEnd = 0;
	const paint = () => fogPaint({ ...settings, veil: dark.wanted }, dark.onDark);
	const unlevel = dark.onlevel(() => swap?.paint(paint()));
	// The heatmap replaces the shared layer at its full opacity, so it waits for that layer's fade-in.
	const apply = () => {
		timer = null;
		swap?.set(url);
	};
	const schedule = () => {
		if (!swap || timer) return;
		const wait = fadeEnd - performance.now();
		if (wait > 0) timer = setTimeout(apply, wait);
		else apply();
	};
	const ready = () => {
		if (swap || !m.getStyle()) return;
		m.off('style.load', ready);
		swap = createSourceSwap(m, {
			id: 'fog',
			layer: { type: 'heatmap', 'source-layer': SOURCE_LAYER },
			paint: paint(),
			opacity: 'heatmap-opacity',
			maxzoom: 19,
			before: dark.before,
			onshown: dark.cover
		});
		fadeEnd = performance.now() + FADE.ms;
		schedule();
	};
	m.on('style.load', ready);
	ready();
	return {
		set(u) {
			url = u;
			schedule();
		},
		paint(s) {
			settings = s;
			swap?.paint(paint());
		},
		destroy() {
			m.off('style.load', ready);
			unlevel();
			if (timer) clearTimeout(timer);
			timer = null;
			swap?.destroy();
			swap = null;
			dark.cover(false);
		}
	};
}
