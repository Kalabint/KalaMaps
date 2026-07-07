import { browser } from '$app/environment';
import { viewStateStore } from '$lib/stores/viewState';
import { parseViewStateParams } from '$lib/utils/viewStateUrl';

/** @type {import('./$types').PageLoad} */
export async function load({ url }) {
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

	return { initialViewState, timeRange, deviceIds, view };
}
