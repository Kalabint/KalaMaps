import maplibregl from 'maplibre-gl';
import { MAP_STYLE_URL } from '$lib/publicConfig';

interface ViewInit {
	longitude: number;
	latitude: number;
	zoom: number;
	pitch?: number;
	bearing?: number;
}

export function createKalaMap(container: HTMLElement, vs: ViewInit): maplibregl.Map {
	const map = new maplibregl.Map({
		container,
		style: MAP_STYLE_URL,
		center: [vs.longitude, vs.latitude],
		zoom: vs.zoom,
		pitch: vs.pitch ?? 0,
		bearing: vs.bearing ?? 0,
		attributionControl: false
	});

	const isMobile = window.matchMedia('(max-width: 767px)').matches;
	if (isMobile) {
		map.addControl(new maplibregl.NavigationControl(), 'top-left');
		map.addControl(new maplibregl.ScaleControl({ maxWidth: 100, unit: 'metric' }), 'bottom-left');
		map.addControl(new maplibregl.AttributionControl({ compact: true }), 'top-right');
	} else {
		map.addControl(new maplibregl.NavigationControl(), 'top-right');
		map.addControl(new maplibregl.ScaleControl({ maxWidth: 100, unit: 'metric' }), 'bottom-left');
		map.addControl(new maplibregl.AttributionControl({ compact: false }), 'bottom-right');
	}

	return map;
}
