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
	// One placement set for every width — MapShell CSS handles the chrome offsets
	// (56px bars <=1023px; sidebar-width + menu-row lift for the scale >=1024px):
	// nav top-right, scale (distance) bottom-left, attribution bottom-right
	// (collapsed to the (i) pill on mobile).
	const isMobile = window.matchMedia('(max-width: 1023px)').matches;
	const dataCredit =
		'<a href="https://github.com/Kalabint/KalaMaps" target="_blank" rel="noopener">Data provided by KalaMaps</a>';
	map.addControl(new maplibregl.NavigationControl(), 'top-right');
	map.addControl(new maplibregl.ScaleControl({ maxWidth: 100, unit: 'metric' }), 'bottom-left');
	map.addControl(
		new maplibregl.AttributionControl({ compact: isMobile, customAttribution: dataCredit }),
		'bottom-right'
	);
	// maplibre opens the compact pill expanded until the first drag.
	if (isMobile)
		map.once('idle', () =>
			container
				.querySelector('.maplibregl-ctrl-attrib')
				?.classList.remove('maplibregl-compact-show')
		);

	return map;
}
