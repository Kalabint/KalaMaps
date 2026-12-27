/**
 * Quiet place names on a map: one symbol layer under deck's, so that tracks and
 * the live device layer stay above. Colours are the theme's, with a halo, to read
 * on a bright and on a dark ground.
 */
import type maplibregl from 'maplibre-gl';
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
	// getComputedStyle resolves light-dark() for the theme of the moment.
	const probe = document.createElement('span');
	probe.hidden = true;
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
	const paint = () => {
		if (!map.getLayer(ID)) return;
		map.setPaintProperty(ID, 'text-color', colour('--km-text-strong'));
		map.setPaintProperty(ID, 'text-halo-color', colour('--km-surface-sunk'));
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

	const scheme = window.matchMedia('(prefers-color-scheme: light)');
	scheme.addEventListener('change', paint);
	const theme = new MutationObserver(paint);
	theme.observe(document.documentElement, { attributeFilter: ['data-theme'] });

	return {
		set(places) {
			held = places;
			(map.getSource(ID) as maplibregl.GeoJSONSource | undefined)?.setData(data());
		},
		destroy() {
			dead = true;
			scheme.removeEventListener('change', paint);
			theme.disconnect();
			map.off('load', add);
			probe.remove();
			// A map being removed has no style left to take them from.
			if (map.style && map.getLayer(ID)) map.removeLayer(ID);
			if (map.style && map.getSource(ID)) map.removeSource(ID);
		}
	};
}
