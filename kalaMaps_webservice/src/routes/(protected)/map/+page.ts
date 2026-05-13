import { parseViewStateParams } from '$lib/utils/viewStateUrl';

/** @type {import('./$types').PageLoad} */
export async function load({ url }) {
	const { initialViewState, timeRange, deviceIds, view } = parseViewStateParams(url);
	return { initialViewState, timeRange, deviceIds, view };
}
