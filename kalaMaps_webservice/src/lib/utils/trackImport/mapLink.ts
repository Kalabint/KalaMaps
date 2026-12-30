/** The /map link to an imported file: its whole time span, its extent in view. */
import { formatPeriod } from '$lib/utils/urlState';
import { deviceRefKey, type DeviceRef } from '$lib/deviceRef';
import type { FileContent } from '$lib/shared/trackImport';

/** Mercator y as a share of the world's height. */
const mercator = (lat: number): number => {
	const rad = (Math.max(-85, Math.min(85, lat)) * Math.PI) / 180;
	return Math.log(Math.tan(Math.PI / 4 + rad / 2)) / (2 * Math.PI);
};

export function importMapLink(
	device: DeviceRef,
	summary: Pick<FileContent, 'first' | 'last' | 'bounds'>,
	view: { width: number; height: number }
): string {
	const q = new URLSearchParams({ device: deviceRefKey(device) });
	const { first, last, bounds } = summary;
	// a second to each side: the window's ends would otherwise cut the first and last fix
	if (first != null && last != null)
		q.set('period', formatPeriod(new Date(first - 1000), new Date(last + 1000)));
	if (bounds) {
		const [west, south, east, north] = bounds;
		// the zoom at which the extent takes two thirds of the view (512 px world at zoom 0)
		const fit = (share: number, px: number) =>
			Math.log2((px * (2 / 3)) / (512 * Math.max(share, 1e-6)));
		const zoom = Math.min(
			fit((east - west) / 360, view.width),
			fit(mercator(north) - mercator(south), view.height),
			15
		);
		q.set('longitude', ((west + east) / 2).toFixed(5));
		q.set('latitude', ((south + north) / 2).toFixed(5));
		q.set('zoom', Math.max(zoom, 1).toFixed(2));
	}
	return `/map?${q}`;
}
