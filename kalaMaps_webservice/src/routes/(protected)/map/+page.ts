/** @type {import('./$types').PageLoad} */
export async function load({ url }) {
	const lon     = parseFloat(url.searchParams.get('lon')     ?? '0');
	const lat     = parseFloat(url.searchParams.get('lat')     ?? '0');
	const zoom    = parseFloat(url.searchParams.get('zoom')    ?? '10');
	const pitch   = parseFloat(url.searchParams.get('pitch')   ?? '0');
	const bearing = parseFloat(url.searchParams.get('bearing') ?? '0');
	const t_start    = url.searchParams.get('t_start');
	const t_end      = url.searchParams.get('t_end');
	const device_ids = url.searchParams.get('device_ids')?.split(',') ?? [];
	const view       = url.searchParams.get('view') ?? 'default';

	return {
		initialViewState: { longitude: lon, latitude: lat, zoom, pitch, bearing },
		timeRange: { start: t_start, end: t_end },
		deviceIds: device_ids,
		view
	};
}
