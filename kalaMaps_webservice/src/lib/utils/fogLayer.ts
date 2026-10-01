/**
 * The fog-of-war layer: a MapLibre heatmap over the track tiles whose colour
 * ramp is a dark veil at zero density and clear from `clearAt` up.
 */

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

const VEIL_RGB = '12, 14, 22';

/** The Web Mercator world, for the veil while no fog layer is drawn. */
export const FOG_WORLD: GeoJSON.Feature<GeoJSON.Polygon> = {
	type: 'Feature',
	properties: {},
	geometry: {
		type: 'Polygon',
		coordinates: [
			[
				[-180, -85.0511],
				[180, -85.0511],
				[180, 85.0511],
				[-180, 85.0511],
				[-180, -85.0511]
			]
		]
	}
};

/** Fill paint of that veil: the heatmap's zero-density colour. */
export function veilPaint(s: FogSettings): Record<string, unknown> {
	return { 'fill-color': `rgb(${VEIL_RGB})`, 'fill-opacity': s.veil, 'fill-antialias': false };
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
