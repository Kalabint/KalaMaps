/**
 * Convert a geographic coordinate to a Web Mercator tile index at the given zoom level.
 * Returns [x, y] where x is the column and y is the row (TMS/XYZ convention).
 */
export function tileXY(lon: number, lat: number, z: number): [number, number] {
	const n = 2 ** z;
	const x = Math.floor(((lon + 180) / 360) * n);
	const latRad = (lat * Math.PI) / 180;
	const y = Math.floor(
		((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n
	);
	return [x, y];
}
