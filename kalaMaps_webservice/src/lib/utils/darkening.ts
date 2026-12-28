/**
 * The one owner of "the map is darker": like ViewportManager for the camera,
 * tools never draw their own black. A tool declares how dark it wants the map
 * (MapTool.dim); MapWorkspace takes the darkest request, mounts one of these on
 * the map, and gives the container the matching backdrop (darkBackdrop).
 *
 * One `background` layer at the level; it fades in, follows the level, and at
 * level 0 fades out and goes (fade.ts). A tool that draws the darkness itself
 * (Fog of war's heatmap, which clears it along tracks) calls cover(true): the
 * layer hides under it at once and the tool paints the same level (`level`,
 * onlevel), so the map is darkened once, not twice. cover(false) fades the layer
 * back in from 0, crossing the tool's own darkness as that fades out.
 *
 * The requests are chosen on the bright map. On the dark one (ground(true),
 * mapPalette.ts) the same request lays only DARK_SHARE of them, so that what is
 * under it stays to be seen.
 */
import type maplibregl from 'maplibre-gl';
import { holdDarkMap } from '$lib/theme';
import { addFaded, FADE, fadeTo } from '$lib/utils/fade';
import { DARK_GROUND, parseColour } from '$lib/utils/mapPalette';

export const DARKEN = 'map-darkening';

const COLOUR = [12, 14, 22];
/** The darkening's colour as the rgb() arguments, for the tools that paint it themselves. */
export const DARK_RGB = COLOUR.join(', ');
/** The basemap's background colour (liberty, MAP_STYLE_URL): #f8f4f0. */
const BASEMAP_BG = [248, 244, 240];
const DARK_BG = parseColour(DARK_GROUND)!;
/** The part of a requested level that is laid on the dark map. */
export const DARK_SHARE = 0.45;

/** The darkening over the basemap background, as a CSS colour: the container under a canvas that has not drawn yet. */
export function darkBackdrop(level: number, dark = false): string {
	const l = dark ? level * DARK_SHARE : level;
	const bg = dark ? DARK_BG : BASEMAP_BG;
	const c = COLOUR.map((v, i) => Math.round(v * l + bg[i] * (1 - l)));
	return `rgb(${c.join(', ')})`;
}

/** What of a tool (MapTool) says it needs the dark map under it. */
export interface GroundTool {
	darkGround?: boolean;
}

/**
 * Keeps the dark palette up while any enabled tool draws light on the ground: a
 * washed bright map keeps its black names on dark grey. A dim alone does not ask
 * for it: the fog's veil is read against the bright map. Call it with the enabled
 * tools each time they change, and with none when the map goes.
 */
export function groundHold(): (tools: GroundTool[]) => void {
	let release: (() => void) | null = null;
	return (tools) => {
		const wanted = tools.some((t) => t.darkGround);
		if (wanted) release ??= holdDarkMap();
		else {
			release?.();
			release = null;
		}
	};
}

export type DarkMap = Pick<
	maplibregl.Map,
	| 'addLayer'
	| 'removeLayer'
	| 'getLayer'
	| 'getPaintProperty'
	| 'setPaintProperty'
	| 'setLayoutProperty'
	| 'on'
	| 'off'
	| 'once'
>;

export interface Darkening {
	/** The level laid on the map, 0..1. */
	readonly level: number;
	/** The level asked for: what a tool draws whose own picture is the darkness (fog). */
	readonly wanted: number;
	readonly onDark: boolean;
	/** The layer the darkness lies under, a tool's own too; undefined: on top. */
	readonly before: string | undefined;
	/** The level now wanted, as it is meant on the bright map. */
	set(level: number): void;
	/** Whether the map under it is the dark one. */
	ground(dark: boolean): void;
	/** A tool draws the darkness itself: hide the layer under it. */
	cover(on: boolean): void;
	/** Calls fn with each new level; returns its unsubscribe. */
	onlevel(fn: (level: number) => void): () => void;
	destroy(): void;
}

/** Waits for the style like the tools do: add at once, else on style.load. */
export function mountDarkening(m: DarkMap, before?: string): Darkening {
	let level = 0;
	let wanted = 0;
	let onDark = false;
	let covered = false;
	/** The removal after a fade-out; a level before it takes the layer back. */
	let removal: ReturnType<typeof setTimeout> | null = null;
	const listeners = new Set<(l: number) => void>();
	const keep = () => {
		if (removal) clearTimeout(removal);
		removal = null;
	};
	const drop = () => {
		keep();
		if (m.getLayer(DARKEN)) m.removeLayer(DARKEN);
	};

	const sync = () => {
		if (level <= 0) {
			if (m.getLayer(DARKEN) && !removal) {
				fadeTo(m, DARKEN, 0);
				removal = setTimeout(drop, FADE.ms);
			}
			return;
		}
		keep();
		if (!m.getLayer(DARKEN)) {
			try {
				addFaded(
					m,
					{
						id: DARKEN,
						type: 'background',
						paint: { 'background-color': `rgb(${DARK_RGB})` }
					},
					'background-opacity',
					level,
					before
				);
			} catch {
				return; // "Style is not done loading": style.load calls again
			}
		} else {
			fadeTo(m, DARKEN, level);
		}
		m.setLayoutProperty(DARKEN, 'visibility', covered ? 'none' : 'visible');
	};
	m.on('style.load', sync);
	const relevel = () => {
		const l = onDark ? wanted * DARK_SHARE : wanted;
		if (l === level) return;
		level = l;
		sync();
		for (const fn of listeners) fn(level);
	};

	return {
		before,
		get level() {
			return level;
		},
		get wanted() {
			return wanted;
		},
		get onDark() {
			return onDark;
		},
		set(l) {
			wanted = l;
			relevel();
		},
		ground(dark) {
			onDark = dark;
			relevel();
		},
		cover(on) {
			if (on === covered) return;
			covered = on;
			if (!m.getLayer(DARKEN)) return;
			if (on) {
				m.setLayoutProperty(DARKEN, 'visibility', 'none');
				return;
			}
			// From 0: drawn at 0 for one frame, then the fade to the level starts from there.
			fadeTo(m, DARKEN, 0, 0);
			m.setLayoutProperty(DARKEN, 'visibility', 'visible');
			m.once('render', () => {
				if (!covered && !removal && level > 0 && m.getLayer(DARKEN)) fadeTo(m, DARKEN, level);
			});
		},
		onlevel(fn) {
			listeners.add(fn);
			return () => listeners.delete(fn);
		},
		destroy() {
			m.off('style.load', sync);
			listeners.clear();
			drop();
		}
	};
}
