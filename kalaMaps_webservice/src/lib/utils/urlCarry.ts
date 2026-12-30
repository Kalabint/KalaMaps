/**
 * What a link between pages takes along: the URL's `device`, `layers` and `traffic`, its
 * trip window (`from`/`to`, only with a device and both ends) and the in-session
 * camera, for the pages that read them on arrival, and whether the followed
 * device comes along (keepsFollow). `layers` and `traffic` are /map's alone; they
 * ride through the other pages so that a bare link back to /map keeps what was
 * switched on.
 * A link that has its own query keeps it.
 */
import { get } from 'svelte/store';
import { viewStateStore } from '$lib/stores/viewState';
import { urlSlice } from '$lib/utils/urlState';
import { cameraPatch } from '$lib/utils/viewStateUrl';

/** Paths (and everything below them) that read `device` and the camera. */
const CARRY_PATHS = ['/map', '/trip-replay', '/insights'];

export function carries(path: string): boolean {
	return CARRY_PATHS.some((p) => path === p || path.startsWith(`${p}/`));
}

/**
 * Whether a followed device stays followed on `path`: the map, the insights tools and a
 * device's own settings page, whose way back is to the map with it chosen. Anywhere else
 * the follow ends with the navigation; Replay's camera would run after the live device.
 */
export function keepsFollow(path: string): boolean {
	if (/^\/settings\/devices\/[^/]+(:|%3A)\d+$/i.test(path)) return true;
	return ['/map', '/insights'].some((p) => path === p || path.startsWith(`${p}/`));
}

/** The query to add to a link to `path`; empty for paths that read neither. */
export function carryQuery(path: string, from: URL): URLSearchParams {
	const q = new URLSearchParams();
	if (!carries(path)) return q;
	const trip = urlSlice('trip').read(from);
	if (trip.device) q.set('device', trip.device);
	// A window alone names no trip, and only a pair names one: carry both or none.
	if (trip.device && trip.from && trip.to) {
		q.set('from', trip.from);
		q.set('to', trip.to);
	}
	// Empty is a value: everything switched off (layerSet).
	const { layers } = urlSlice('layers').read(from);
	if (layers !== null) q.set('layers', layers);
	const { traffic } = urlSlice('traffic').read(from);
	if (traffic !== null) q.set('traffic', traffic);
	// 0/0 is viewStateStore's never-written value.
	const v = get(viewStateStore);
	if (v.longitude !== 0 || v.latitude !== 0)
		for (const [k, val] of Object.entries(cameraPatch(v))) if (val != null) q.set(k, val);
	return q;
}
