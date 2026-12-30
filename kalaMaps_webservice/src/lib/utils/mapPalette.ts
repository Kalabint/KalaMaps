/**
 * The base map's dark form: the same style (publicConfig.ts) with other colours, so
 * that labels and roads stay where they are and a switch keeps every source and
 * layer the tools have added. The bright map is the style as it comes.
 *
 * What is dark is decided by mapDark (theme.ts). createKalaMap mounts this on every
 * map it makes.
 */
import type { PaintMap } from '$lib/utils/fade';
import type { LayerSpecification, Map, StyleSpecification } from 'maplibre-gl';
import { MAP_ATTRIBUTION } from '$lib/publicConfig';
import { mapDark } from '$lib/theme';

// theme-lint: data colour (base map paint, the dark form)
export const DARK_GROUND = '#202225';

type Paint = Record<string, unknown>;

/** A layer's colour, halo colour and outline colour; a missing one follows the rule. */
interface Look {
	colour: string;
	halo?: string;
	outline?: string;
}

/**
 * The style's place dot is a black image, which a paint value cannot turn; the dark
 * map names one of ours in its place.
 */
const STYLE_DOT = 'circle_11_black';
export const PLACE_DOT = 'km-place-dot';
const PLACE_DOT_RGB = [173, 177, 185]; // theme-lint: data colour (base map image, the dark form)

/** A filled circle, as large as the style's dot (11 px), at four times its pixels. */
export function placeDot(size = 44) {
	const data = new Uint8Array(size * size * 4);
	const r = size / 2;
	for (let y = 0; y < size; y++)
		for (let x = 0; x < size; x++) {
			const inside = r - Math.hypot(x + 0.5 - r, y + 0.5 - r);
			data.set(
				[...PLACE_DOT_RGB, Math.round(255 * Math.min(1, Math.max(0, inside)))],
				(y * size + x) * 4
			);
		}
	return { width: size, height: size, data };
}

const label = (colour: string, halo = '#17181b'): Look => ({ colour, halo });

/** The dark map's city names, also worn by the names drawn on it (placeLabels.ts). */
// theme-lint: data colour (base map paint, the dark form)
export const DARK_CITY_LABEL = label('#c6c9d0');

/**
 * First match on the layer id wins. Roads are lighter than the ground, motorway
 * first and path last, and nearly grey: the speed colours lie on them.
 */
// theme-lint: data colour (base map paint, the dark form)
const LOOKS: [RegExp, Look][] = [
	[/^background$/, { colour: DARK_GROUND }],
	[/^park$/, { colour: '#1f2723', outline: '#27342b' }],
	[/^park_outline/, { colour: '#27342b' }],
	[/^landuse_residential/, { colour: '#26282c' }],
	[/^landcover_wood/, { colour: '#1c2a21' }],
	[/^landcover_grass/, { colour: '#222c25' }],
	[/^landcover_ice/, { colour: '#323b42' }],
	[/^landcover_sand/, { colour: '#2c2a24' }],
	[/^landuse_(pitch|track|cemetery)/, { colour: '#222a24' }],
	[/^landuse_hospital/, { colour: '#2b2327' }],
	[/^landuse_school/, { colour: '#29281f' }],
	[/^water$/, { colour: '#172c42' }],
	[/^waterway_(line_)?label|^water_name/, label('#7d9fc6', '#121f2e')],
	[/^waterway/, { colour: '#1f3a56' }],
	[/^aeroway_fill/, { colour: '#2a2c30' }],
	[/^aeroway/, { colour: '#3b3e44' }],
	[/_casing$/, { colour: '#151619' }],
	[/rail/, { colour: '#4a4c52' }],
	[/^tunnel_motorway/, { colour: '#5c5143' }],
	[/^tunnel_(trunk|secondary|link)/, { colour: '#48463f' }],
	[/^tunnel_/, { colour: '#383a3f' }],
	[/_motorway(_link)?$/, { colour: '#7a6a52' }],
	[/_trunk_primary$/, { colour: '#676154' }],
	[/_(secondary_tertiary|link)$/, { colour: '#57554e' }],
	[/_(minor|street)$/, { colour: '#46494f' }],
	[/_service_track$/, { colour: '#3b3e43' }],
	[/_path_pedestrian$/, { colour: '#55514a' }],
	[/^building/, { colour: '#2d2f34', outline: '#3b3e44' }],
	[/^boundary_3/, { colour: '#575b63' }],
	[/^boundary/, { colour: '#7d818b' }],
	[/^highway-name-path/, label('#8a8274')],
	[/^highway-name/, label('#9b9ea5')],
	[/^poi_transit/, label('#83a7cc')],
	[/^(poi|airport)/, label('#9a9ea6')],
	[/^label_country/, label('#d3d6dc')],
	[/^label_(city|town)/, DARK_CITY_LABEL],
	[/^label_/, label('#adb1b9')]
];

type Rgba = [number, number, number, number];

/** A colour as the style writes it (#hex, rgb(), hsl()); null for any other string. */
export function parseColour(text: string): Rgba | null {
	const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(text)?.[1];
	if (hex) {
		const full = hex.length < 6 ? [...hex].map((c) => c + c).join('') : hex;
		const at = (i: number) => parseInt(full.slice(i, i + 2), 16);
		return [at(0), at(2), at(4), full.length === 8 ? at(6) / 255 : 1];
	}
	const call = /^(rgb|hsl)a?\(([^)]*)\)$/i.exec(text.trim());
	if (!call) return null;
	const n = call[2].split(',').map((v) => parseFloat(v));
	if (n.length < 3 || n.some((v) => !Number.isFinite(v))) return null;
	const alpha = n.length > 3 ? n[3] : 1;
	if (call[1].toLowerCase() === 'rgb') return [n[0], n[1], n[2], alpha];
	const [h, s, l] = [n[0], n[1] / 100, n[2] / 100];
	const f = (k: number) => {
		const a = s * Math.min(l, 1 - l);
		const x = (k + h / 30) % 12;
		return Math.round(255 * (l - a * Math.max(-1, Math.min(x - 3, 9 - x, 1))));
	};
	return [f(0), f(8), f(4), alpha];
}

const css = ([r, g, b, a]: Rgba) => `rgba(${r}, ${g}, ${b}, ${a})`; // theme-lint: data colour (base map paint)

/**
 * For a layer the table does not know (the style is the tile host's and may grow):
 * lightness turned round between the ground and a soft white, colour muted.
 */
export function darken([r, g, b, a]: Rgba): Rgba {
	const mean = (r + g + b) / 3;
	const lightness = 34 + (1 - mean / 255) * 150;
	const c = [r, g, b].map((v) =>
		Math.round(Math.min(255, Math.max(0, lightness + (v - mean) * 0.4)))
	);
	return [c[0], c[1], c[2], a];
}

/** Every colour inside a paint value, stops and expressions included, through `to`. */
function recolour(value: unknown, to: (c: Rgba) => Rgba): unknown {
	if (typeof value === 'string') {
		const c = parseColour(value);
		return c ? css(to(c)) : value;
	}
	if (Array.isArray(value)) return value.map((v) => recolour(v, to));
	if (value && typeof value === 'object')
		return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, recolour(v, to)]));
	return value;
}

/** The paint properties of a layer that differ on the dark map, with their dark values. */
export function darkPaint(layer: LayerSpecification): Paint {
	const paint = (layer.paint ?? {}) as Paint;
	const look = LOOKS.find(([id]) => id.test(layer.id))?.[1];
	const out: Paint = {};
	for (const [prop, value] of Object.entries(paint)) {
		if (!prop.endsWith('-color')) continue;
		const target = prop.endsWith('halo-color')
			? look?.halo
			: prop.endsWith('outline-color')
				? look?.outline
				: look?.colour;
		const rgb = target ? parseColour(target) : null;
		// The style's transparency stays: only the hue and lightness are the table's.
		out[prop] = recolour(value, rgb ? (c) => [rgb[0], rgb[1], rgb[2], c[3]] : darken);
	}
	// Images are dimmed, never recoloured.
	if (layer.type === 'symbol' && layer.layout?.['icon-image'] && !darkLayout(layer)['icon-image'])
		out['icon-opacity'] = 0.65;
	if (layer.type === 'fill' && paint['fill-pattern']) out['fill-opacity'] = 0.15;
	if (layer.type === 'raster') {
		out['raster-brightness-max'] = 0.25;
		out['raster-saturation'] = -0.5;
	}
	return out;
}

/** The layout properties that differ on the dark map: where the style's dot is named. */
export function darkLayout(layer: LayerSpecification): Paint {
	const icon = (layer.layout as Paint | undefined)?.['icon-image'];
	const to = (v: unknown): unknown =>
		v === STYLE_DOT ? PLACE_DOT : Array.isArray(v) ? v.map(to) : v;
	return JSON.stringify(icon)?.includes(`"${STYLE_DOT}"`) ? { 'icon-image': to(icon) } : {};
}

export function darkStyle(style: StyleSpecification): StyleSpecification {
	return {
		...style,
		layers: style.layers.map(
			(l) =>
				({
					...l,
					paint: { ...l.paint, ...darkPaint(l) },
					...('layout' in l ? { layout: { ...l.layout, ...darkLayout(l) } } : {})
				}) as LayerSpecification
		)
	};
}

/**
 * The style with our credit on its sources. A source's own attribution wins over
 * its TileJSON's, an empty one included. Image and video sources show none, and the
 * style's check rejects the property on them.
 */
export function ownCredit(style: StyleSpecification): StyleSpecification {
	return {
		...style,
		sources: Object.fromEntries(
			Object.entries(style.sources).map(([id, source]) => [
				id,
				source.type === 'image' || source.type === 'video'
					? source
					: { ...source, attribution: id === 'openmaptiles' ? MAP_ATTRIBUTION : '' }
			])
		)
	};
}

export type PaletteMap = Pick<Map, 'getLayer'> &
	Pick<PaintMap, 'setPaintProperty'> & {
		setLayoutProperty(id: string, name: string, value: unknown): unknown;
	};

/** Puts one of the two palettes on a living map; only the style's own layers are painted. */
export function applyPalette(map: PaletteMap, base: LayerSpecification[], dark: boolean): void {
	for (const layer of base) {
		if (!map.getLayer(layer.id)) continue;
		const own = (layer.paint ?? {}) as Paint;
		// undefined takes a property the style does not set off again.
		for (const [prop, value] of Object.entries(darkPaint(layer)))
			map.setPaintProperty(layer.id, prop, dark ? value : own[prop]);
		const layout = (layer.layout ?? {}) as Paint;
		for (const [prop, value] of Object.entries(darkLayout(layer)))
			map.setLayoutProperty(layer.id, prop, dark ? value : layout[prop]);
	}
}

/**
 * Gives the map its style, dark from the first frame where that is wanted, and
 * turns it with mapDark until the map is removed. The container shows the dark
 * ground while the canvas has not drawn.
 */
export function mountMapPalette(map: Map, styleUrl: string): void {
	const container = map.getContainer();
	container.style.setProperty('--km-map-ground', DARK_GROUND);
	let dark = false;
	let base: LayerSpecification[] | null = null;
	let painted = false;
	let loaded = false;
	const turn = () => {
		if (!loaded || !base || painted === dark) return;
		painted = dark;
		applyPalette(map, base, dark);
	};
	const stop = mapDark.subscribe((d) => {
		dark = d;
		container.classList.toggle('km-map-dark', d);
		turn();
	});
	map.setMissingStyleImageResolver((id) => {
		if (id === PLACE_DOT && !map.hasImage(PLACE_DOT))
			map.addImage(PLACE_DOT, placeDot(), { pixelRatio: 4 });
	});
	map.on('style.load', () => {
		loaded = true;
		turn();
	});
	map.once('remove', stop);
	map.setStyle(styleUrl, {
		diff: false,
		transformStyle: (_previous, next) => {
			base = next.layers;
			painted = dark;
			// The host's style does not get to make a globe of the map.
			const own = { ...ownCredit(next), projection: { type: 'mercator' as const } };
			return dark ? darkStyle(own) : own;
		}
	});
}
