/**
 * Quiet place names on a map: one symbol layer under deck's, so that tracks and
 * the live device layer stay above. Colours follow the ground they lie on, the base
 * map's own look (mapDark), not the app's mode: each can be dark while the other is
 * bright.
 */
import type * as maplibregl from 'maplibre-gl';
import { mapDark } from '$lib/theme';
import { DARK_CITY_LABEL } from './mapPalette';
import type { NamedPlace } from './places';

export const LABEL_MIN_ZOOM = 12;
const ID = 'km-place-labels';

export interface PlaceLabels {
	set(places: readonly NamedPlace[]): void;
	destroy(): void;
}

export function mountPlaceLabels(map: maplibregl.Map): PlaceLabels {
	let held: readonly NamedPlace[] = [];
	let dead = false;
	// getComputedStyle resolves light-dark() for the probe's own scheme: the bright
	// map takes the light values also while the app is dark.
	const probe = document.createElement('span');
	probe.hidden = true;
	probe.className = 'km-on-bright';
	map.getContainer().appendChild(probe);
	const colour = (name: string) => {
		probe.style.color = `var(${name})`;
		return getComputedStyle(probe).color;
	};
	const data = (): GeoJSON.FeatureCollection => ({
		type: 'FeatureCollection',
		features: held.map((p) => ({
			type: 'Feature',
			properties: { name: p.name },
			geometry: { type: 'Point', coordinates: [p.lon, p.lat] }
		}))
	});
	let dark = false;
	const paint = () => {
		if (!map.getLayer(ID)) return;
		const text = dark ? DARK_CITY_LABEL.colour : colour('--km-text-strong');
		const halo = dark ? DARK_CITY_LABEL.halo : colour('--km-surface-sunk');
		map.setPaintProperty(ID, 'text-color', text);
		map.setPaintProperty(ID, 'text-halo-color', halo);
	};
	const add = () => {
		if (dead || map.getSource(ID)) return;
		const layers = map.getStyle().layers;
		// The style's own face: its glyph server has no other.
		let font: unknown;
		for (const l of layers) if (l.type === 'symbol') font ??= l.layout?.['text-font'];
		map.addSource(ID, { type: 'geojson', data: data() });
		map.addLayer(
			{
				id: ID,
				type: 'symbol',
				source: ID,
				minzoom: LABEL_MIN_ZOOM,
				layout: {
					'text-field': ['get', 'name'],
					'text-size': 13,
					// Below the point: a device standing there covers the point itself.
					'text-anchor': 'top',
					'text-offset': [0, 1],
					...(font ? { 'text-font': font as string[] } : {})
				},
				paint: { 'text-halo-width': 1.6 }
			},
			layers.find((l) => (l as { type: string }).type === 'custom')?.id
		);
		paint();
	};
	if (map.isStyleLoaded()) add();
	else map.once('load', add);

	const stop = mapDark.subscribe((d) => {
		dark = d;
		paint();
	});

	return {
		set(places) {
			held = places;
			(map.getSource(ID) as maplibregl.GeoJSONSource | undefined)?.setData(data());
		},
		destroy() {
			dead = true;
			stop();
			map.off('load', add);
			probe.remove();
			// A map being removed has no style left to take them from.
			if (map.style && map.getLayer(ID)) map.removeLayer(ID);
			if (map.style && map.getSource(ID)) map.removeSource(ID);
		}
	};
}
