/**
 * The map centre is two registry keys (a km_settings value is one scalar) shown
 * and edited as ONE point on the System page: "lat, lon".
 */
export const MAP_CENTRE_KEYS = {
	lat: 'webservice.map_center_lat',
	lon: 'webservice.map_center_lon'
} as const;

export const MAP_CENTRE_DESCRIPTION =
	'Default map centre for all map views as "latitude, longitude" (URL/user state wins over it). Paste a point from a map app.';

const LAT_MAX = 90;
const LON_MAX = 180;

/** "47.37807, 8.53962" for display. */
export function formatLatLon(lat: number, lon: number): string {
	return `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
}

/**
 * Parses a point pasted from a map app: two numbers separated by a comma and/or
 * whitespace, optional parentheses. Returns the point, or an error message.
 */
export function parseLatLon(text: string): { lat: number; lon: number } | { error: string } {
	const parts = text
		.replace(/[()°]/g, ' ')
		.trim()
		.split(/\s*,\s*|\s+/)
		.filter((p) => p !== '');
	if (parts.length !== 2) return { error: 'Enter "latitude, longitude", e.g. 47.37807, 8.53962' };
	const [lat, lon] = parts.map(Number);
	if (!isFinite(lat) || !isFinite(lon)) return { error: 'Latitude and longitude must be numbers' };
	if (Math.abs(lat) > LAT_MAX) return { error: `Latitude must be within ±${LAT_MAX}` };
	if (Math.abs(lon) > LON_MAX) return { error: `Longitude must be within ±${LON_MAX}` };
	return { lat, lon };
}
