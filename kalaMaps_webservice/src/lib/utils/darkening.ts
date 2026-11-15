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
 */
import type maplibregl from 'maplibre-gl';
import { addFaded, FADE, fadeTo } from '$lib/utils/fade';

export const DARKEN = 'map-darkening';

const COLOUR = [12, 14, 22];
/** The darkening's colour as the rgb() arguments, for the tools that paint it themselves. */
export const DARK_RGB = COLOUR.join(', ');
/** The basemap's background colour (liberty, MAP_STYLE_URL): #f8f4f0. */
const BASEMAP_BG = [248, 244, 240];

/** The darkening over the basemap background, as a CSS colour: the container under a canvas that has not drawn yet. */
export function darkBackdrop(level: number): string {
	const c = COLOUR.map((v, i) => Math.round(v * level + BASEMAP_BG[i] * (1 - level)));
	return `rgb(${c.join(', ')})`;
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
	/** The level now wanted, 0..1. */
	readonly level: number;
	set(level: number): void;
	/** A tool draws the darkness itself: hide the layer under it. */
	cover(on: boolean): void;
	/** Calls fn with each new level; returns its unsubscribe. */
	onlevel(fn: (level: number) => void): () => void;
	destroy(): void;
}

/** Waits for the style like the tools do: add at once, else on style.load. */
export function mountDarkening(m: DarkMap): Darkening {
	let level = 0;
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
					level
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

	return {
		get level() {
			return level;
		},
		set(l) {
			if (l === level) return;
			level = l;
			sync();
			for (const fn of listeners) fn(level);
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
