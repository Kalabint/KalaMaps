/**
 * future_path.js — throttled predict-path fetcher.
 *
 * Call update(position) on each LiveData tick.  Fires /api/predict-path at most
 * once per MIN_MOVE_M metres of device movement, then writes segments to the
 * futurePathData store for the DeckGL PathLayer.
 */
import { futurePathData } from '$lib/stores/shared';
import { KNOTS_TO_KMH } from '$lib/shared/units';

const MIN_MOVE_M = 50; // minimum movement before re-fetching
const EARTH_R = 6_371_000;

/** Prediction horizon in seconds; null = the endpoint's default (120 s, max 300). */
/** @type {number | null} */
let _horizonS = null;

/**
 * The horizon every later fetch asks for, whichever page triggers it: this module
 * is the one fetcher behind futurePathData. null restores the endpoint's default.
 * @param {number | null} s
 */
export function setFuturePathHorizon(s) {
	_horizonS = s;
}

/** @type {number | null} */
let _lastLon = null;
/** @type {number | null} */
let _lastLat = null;
let _inflight = false;

/**
 * @param {{ longitude: number, latitude: number, course?: number, speed?: number }} position
 *   speed is the raw Traccar field, i.e. KNOTS -- converted here, since the endpoint takes km/h.
 */
export async function updateFuturePath(position) {
	const { longitude, latitude, course, speed } = position;
	if (longitude == null || latitude == null) return;

	// Throttle: only re-fetch after MIN_MOVE_M metres of movement
	if (_lastLon != null && _lastLat != null) {
		if (_haversine(_lastLon, _lastLat, longitude, latitude) < MIN_MOVE_M) return;
	}

	if (_inflight) return;
	_inflight = true;
	_lastLon = longitude;
	_lastLat = latitude;

	try {
		const url = new URL('/api/predict-path', window.location.origin);
		url.searchParams.set('lat', latitude.toString());
		url.searchParams.set('lon', longitude.toString());
		if (course != null) url.searchParams.set('course', course.toString());
		// Seeding the integrator with the device's real pace, instead of letting it start from the
		// cell's historical mean, is what stops the first seconds of the path being paced by a guess.
		if (speed != null) url.searchParams.set('speed', (speed * KNOTS_TO_KMH).toString());
		if (_horizonS != null) url.searchParams.set('horizon', _horizonS.toString());

		const res = await fetch(url.toString());
		if (!res.ok) return;

		const data = await res.json();
		/** @type {{ lon: number, lat: number, speed_kmh: number }[]} */
		const segs = data.segments ?? [];

		if (segs.length === 0) {
			futurePathData.set([]);
			return;
		}

		// Convert segments to PathLayer format: pairs of consecutive [lon, lat] points
		const pathSegments = segs
			.map((seg, i) => {
				const next = segs[i + 1];
				return {
					path: next
						? [
								[seg.lon, seg.lat],
								[next.lon, next.lat]
							]
						: [[seg.lon, seg.lat]],
					speed_kmh: seg.speed_kmh
				};
			})
			.filter((s) => s.path.length === 2);

		futurePathData.set(pathSegments);
	} catch {
		// silently ignore — predict-path is best-effort
	} finally {
		_inflight = false;
	}
}

/** Clear the future path (e.g. when device is stopped or deselected). */
export function clearFuturePath() {
	futurePathData.set([]);
	_lastLon = null;
	_lastLat = null;
}

/**
 * @param {number} lon1
 * @param {number} lat1
 * @param {number} lon2
 * @param {number} lat2
 */
function _haversine(lon1, lat1, lon2, lat2) {
	const phi1 = (lat1 * Math.PI) / 180;
	const phi2 = (lat2 * Math.PI) / 180;
	const a =
		Math.sin(((lat2 - lat1) * Math.PI) / 180 / 2) ** 2 +
		Math.cos(phi1) * Math.cos(phi2) * Math.sin(((lon2 - lon1) * Math.PI) / 180 / 2) ** 2;
	return EARTH_R * 2 * Math.asin(Math.sqrt(a));
}
