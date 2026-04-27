import { browser } from '$app/environment';
import { viewStateStore } from '$lib/stores/viewState';

/** @type {import('./$types').PageLoad} */
export async function load({ url, fetch }) {
	const lon     = parseFloat(url.searchParams.get('lon')     ?? '0');
	const lat     = parseFloat(url.searchParams.get('lat')     ?? '0');
	const zoom    = parseFloat(url.searchParams.get('zoom')    ?? '10');
	const pitch   = parseFloat(url.searchParams.get('pitch')   ?? '0');
	const bearing = parseFloat(url.searchParams.get('bearing') ?? '0');
	const t_start    = url.searchParams.get('t_start');
	const t_end      = url.searchParams.get('t_end');
	const device_ids = url.searchParams.get('device_ids')?.split(',') ?? [];
	const view       = url.searchParams.get('view') ?? 'default';

	// Only override the store when the URL explicitly carries position params.
	// Otherwise leave the store as-is so the viewport from the map page is inherited.
	if (browser && (url.searchParams.has('lon') || url.searchParams.has('lat') || url.searchParams.has('zoom'))) {
		viewStateStore.set({ longitude: lon, latitude: lat, zoom, pitch, bearing, transitionDuration: 0 });
	}

	// Fetch resolution breakpoints — single source of truth lives on the server.
	// The result is serialized into page data so DeckGLOverlay and PrefetchManager
	// both derive snap logic from the same values without hardcoding.
	let resolutionBreakpoints: unknown[] = [];
	try {
		const configResp = await fetch('/api/h3-resolution-config');
		if (configResp.ok) resolutionBreakpoints = await configResp.json();
	} catch {
		// Non-fatal: fall back to no-snap behaviour (correct, just suboptimal).
	}

	return {
		initialViewState: { longitude: lon, latitude: lat, zoom, pitch, bearing },
		timeRange: { start: t_start, end: t_end },
		deviceIds: device_ids,
		view,
		resolutionBreakpoints
	};
}
