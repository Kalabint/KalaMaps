import * as maplibregl from 'maplibre-gl';
import '$lib/utils/mapWorker';
import { PHONE_QUERY } from '$lib/stores/ui';
import { MAP_STYLE_URL, DATA_CREDIT } from '$lib/publicConfig';
import { mountMapPalette } from '$lib/utils/mapPalette';

interface ViewInit {
	longitude: number;
	latitude: number;
	zoom: number;
	pitch?: number;
	bearing?: number;
}

/**
 * The scale bar, redrawn only when what it shows can have changed. MapLibre's
 * control rewrites its HTML on every move event, and a followed camera moves
 * the map every frame.
 */
function addScaleControl(map: maplibregl.Map): void {
	const scale = new maplibregl.ScaleControl({ maxWidth: 100, unit: 'metric' });
	map.addControl(scale, 'bottom-left');
	const redraw = (scale as unknown as { _onMove?: () => void })._onMove;
	// Not the MapLibre this was written against: its own listener stays.
	if (typeof redraw !== 'function') return;
	let shown = '';
	map.off('move', redraw);
	map.on('move', () => {
		const now = `${map.getZoom().toFixed(2)}|${map.getCenter().lat.toFixed(2)}|${map.getPitch().toFixed(0)}`;
		if (now === shown) return;
		shown = now;
		redraw();
	});
}

/**
 * Null where no map can be made (a browser without WebGL). MapLibre throws there,
 * and a throw in a mount takes the rest of the page's mount work with it, the
 * phone media queries of the layouts among it.
 */
export function createKalaMap(
	container: HTMLElement,
	vs: ViewInit,
	failed?: (error: unknown) => void
): maplibregl.Map | null {
	let map: maplibregl.Map;
	try {
		map = new maplibregl.Map({
			container,
			center: [vs.longitude, vs.latitude],
			zoom: vs.zoom,
			pitch: vs.pitch ?? 0,
			bearing: vs.bearing ?? 0,
			attributionControl: false,
			// A drag to the side turns the map the same way wherever the pointer is.
			aroundCenter: false,
			// Past a source's last zoom its tiles are drawn larger, not cut up: cutting them
			// places other labels.
			zoomLevelsToOverscale: undefined
			// The style comes from mountMapPalette, which changes it for a dark map on the way.
		} as maplibregl.MapOptions);
	} catch (e) {
		console.error('[map] not made', e);
		failed?.(e);
		return null;
	}
	mountMapPalette(map, MAP_STYLE_URL);

	// MUST match the layout chrome's breakpoint (SidebarLayout/TopBar/BottomMenu
	// flip below 1024px) — the old 767px cutoff left desktop control placement under
	// full-width mobile chrome in the 768–1023 band. MapShell CSS shifts the
	// control containers clear of the 56px bars below 1024px.
	// One placement set for every width — MapShell CSS handles the chrome offsets
	// (56px bars below 1024px; beside the sidebar column for the scale >=1024px):
	// nav top-right, scale (distance) bottom-left, attribution bottom-right
	// (collapsed to the (i) pill on mobile).
	const isMobile = window.matchMedia(PHONE_QUERY).matches;
	const dataCredit = `<a href="https://github.com/Kalabint/KalaMaps" target="_blank" rel="noopener">${DATA_CREDIT}</a>`;
	map.addControl(new maplibregl.NavigationControl(), 'top-right');
	addScaleControl(map);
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
