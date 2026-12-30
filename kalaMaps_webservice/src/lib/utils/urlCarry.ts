/**
 * What a link between pages takes along: the in-session camera, for every page that
 * reads one on arrival, and, for a link with no query of its own, the URL's `device`, `layers` and `traffic`, its
 * trip window (`from`/`to`, only with a device and both ends). Also whether the
 * followed device comes along (keepsFollow). `layers` and `traffic` are /map's
 * alone; they ride through the other pages so that a bare link back to /map keeps
 * what was switched on.
 */
import { get } from 'svelte/store';
import { viewStateStore } from '$lib/stores/viewState';
import { urlSlice, URL_KEYS } from '$lib/utils/urlState';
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

/** What a link says about its own view: a camera, or a drive's window, which frames itself. */
const OWN_VIEW = [...URL_KEYS.camera, 'from', 'to'];

/** The in-session camera added to `q`; 0/0 is viewStateStore's never-written value. */
function addCamera(q: URLSearchParams): void {
	const v = get(viewStateStore);
	if (v.longitude === 0 && v.latitude === 0) return;
	for (const [k, val] of Object.entries(cameraPatch(v))) if (val != null) q.set(k, val);
}

/** The query a link to `to`, followed on `from`, gets; null: the link stays as it is. */
export function carryQuery(to: URL, from: URL): URLSearchParams | null {
	if (!carries(to.pathname)) return null;
	const q = new URLSearchParams(to.search);
	if (to.search) {
		// A page writing its own query is no change of page.
		if (to.pathname === from.pathname || OWN_VIEW.some((k) => q.has(k))) return null;
		addCamera(q);
	} else {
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
		addCamera(q);
	}
	return q.toString() === new URLSearchParams(to.search).toString() ? null : q;
}
