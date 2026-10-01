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

const VEIL = [12, 14, 22];
const VEIL_RGB = VEIL.join(', ');
/** The basemap's background colour (liberty, MAP_STYLE_URL): #f8f4f0. */
const BASEMAP_BG = [248, 244, 240];

/** Paint of the veil `background` layer: the heatmap's zero-density colour. */
export function veilPaint(s: FogSettings): Record<string, unknown> {
	return { 'background-color': `rgb(${VEIL_RGB})`, 'background-opacity': s.veil };
}

/** The veil over the basemap background, as a CSS colour. */
export function veilBackdrop(s: FogSettings): string {
	const c = VEIL.map((v, i) => Math.round(v * s.veil + BASEMAP_BG[i] * (1 - s.veil)));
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
