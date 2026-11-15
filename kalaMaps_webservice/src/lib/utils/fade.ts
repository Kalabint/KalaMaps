/**
 * The one fade: its duration, its ramp, and the adapter each consumer needs.
 *  - fadeAlpha: the ramp, for a shader uniform (tileFade.ts's TileFadeExtension).
 *  - fadePaint / addFaded: MapLibre paint opacity (sourceSwap.ts, the fog veil, the heat dim).
 */
import type maplibregl from 'maplibre-gl';

export const FADE = { ms: 400 };

/** Opacity factor 0..1 for a fade that began age ms ago. */
export function fadeAlpha(age: number): number {
	return Math.min(1, Math.max(0, age / FADE.ms));
}

/** Paint that hides a layer and sets how its opacity property moves later: over ms (default FADE.ms; 0 = at once). */
export function fadePaint(opacity: string, ms: number = FADE.ms): Record<string, unknown> {
	return { [`${opacity}-transition`]: { duration: ms }, [opacity]: 0 };
}

type FadeMap = Pick<maplibregl.Map, 'addLayer' | 'setPaintProperty'>;

/** Adds the layer at opacity 0 and sets its target, which MapLibre's paint transition then fades in. */
export function addFaded(
	m: FadeMap,
	spec: maplibregl.LayerSpecification,
	opacity: string,
	target: number
): void {
	m.addLayer({
		...spec,
		paint: { ...(spec as { paint?: object }).paint, ...fadePaint(opacity) }
	} as maplibregl.LayerSpecification);
	m.setPaintProperty(spec.id, opacity, target);
}
