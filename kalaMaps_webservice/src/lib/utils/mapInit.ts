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

	// MUST match the layout chrome's breakpoint (SidebarLayout/TopBar/BottomMenu
	// flip at 1023px) — the old 767px cutoff left desktop control placement under
	// full-width mobile chrome in the 768–1023 band. MapShell CSS shifts the
	// control containers clear of the 56px bars on ≤1023px.
	const isMobile = window.matchMedia('(max-width: 1023px)').matches;
	const dataCredit =
		'<a href="https://github.com/Kalabint/KalaMaps" target="_blank" rel="noopener">Data provided by KalaMaps</a>';
	if (isMobile) {
		map.addControl(new maplibregl.NavigationControl(), 'top-left');
		map.addControl(new maplibregl.ScaleControl({ maxWidth: 100, unit: 'metric' }), 'bottom-left');
		// bottom-right, not top-right: MapShell's 56px offset keeps it clear of the
		// BottomMenu, and the top edge stays free for the panels.
		map.addControl(
			new maplibregl.AttributionControl({ compact: true, customAttribution: dataCredit }),
			'bottom-right'
		);
	} else {
		map.addControl(new maplibregl.NavigationControl(), 'top-right');
		// Scale bottom-LEFT beside the sidebar (MapShell offsets the container by
		// --sidebar-width, page-overridable); attribution lower-right in EVERY mode.
		map.addControl(new maplibregl.ScaleControl({ maxWidth: 100, unit: 'metric' }), 'bottom-left');
		map.addControl(
			new maplibregl.AttributionControl({ compact: false, customAttribution: dataCredit }),
			'bottom-right'
		);
	}

	return map;
}
