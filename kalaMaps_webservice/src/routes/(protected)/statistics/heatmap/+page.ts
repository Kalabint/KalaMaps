import { browser } from '$app/environment';
import { viewStateStore } from '$lib/stores/viewState';
import { parseViewStateParams } from '$lib/utils/viewStateUrl';

/** @type {import('./$types').PageLoad} */
export async function load({ url, fetch }) {
	const { initialViewState, timeRange, deviceIds, view, lon, lat, zoom, pitch, bearing } =
		parseViewStateParams(url);

	if (
		browser &&
		(url.searchParams.has('lon') || url.searchParams.has('lat') || url.searchParams.has('zoom'))
	) {
		viewStateStore.set({
			longitude: lon,
			latitude: lat,
			zoom,
			pitch,
			bearing,
			transitionDuration: 0
		});
	}

	let resolutionBreakpoints: unknown[] = [];
	try {
		const configResp = await fetch('/api/h3-resolution-config');
		if (configResp.ok) resolutionBreakpoints = await configResp.json();
	} catch {
		// Non-fatal: fall back to no-snap behaviour (correct, just suboptimal).
	}

	return { initialViewState, timeRange, deviceIds, view, resolutionBreakpoints };
}
