/**
 * route_eta.js — pure client-side helpers for the RouteInfoPanel.
 *
 * No H3, no DB, no fetch — all ETAs come back from /api/route-eta already computed.
 * These functions handle only the live countdown and display formatting.
 */

const EARTH_R = 6_371_000;

/**
 * Remaining route distance in metres from a given device position.
 * Scans the geometry forward and sums remaining segments.
 *
 * @param {number[][]} coords  – route geometry as [lon, lat] or [lon, lat, z] pairs
 * @param {[number, number]} deviceLonLat  – current device position [lon, lat]
 * @returns {number} metres remaining, or full route length if device is before start
 */
export function remainingDistance(coords, deviceLonLat) {
	if (!coords || coords.length < 2) return 0;

	let closestIdx = 0;
	let closestDist = Infinity;

	for (let i = 0; i < coords.length; i++) {
		const d = _haversine(deviceLonLat[0], deviceLonLat[1], coords[i][0], coords[i][1]);
		if (d < closestDist) {
			closestDist = d;
			closestIdx = i;
		}
	}

	let remaining = 0;
	for (let i = closestIdx; i < coords.length - 1; i++) {
		remaining += _haversine(coords[i][0], coords[i][1], coords[i + 1][0], coords[i + 1][1]);
	}
	return remaining;
}

/**
 * Blend current GPS speed toward the historical p50 speed over a drift horizon.
 * Starts at actual device speed, converges to p50 after DRIFT_HORIZON_S seconds.
 *
 * @param {number} v_current     – current GPS speed in km/h
 * @param {number} p50           – historical median speed in km/h
 * @param {number} elapsed_s     – seconds since route was activated
 * @param {number} DRIFT_HORIZON_S – lerp horizon in seconds (default 120)
 * @returns {number} effective speed for ETA computation
 */
export function blendedSpeed(v_current, p50, elapsed_s, DRIFT_HORIZON_S = 120) {
	const t = Math.min(elapsed_s / DRIFT_HORIZON_S, 1);
	return v_current + t * (p50 - v_current);
}

/**
 * Format a duration in seconds to a human-readable string.
 * @param {number} s
 * @returns {string} e.g. "4 min" or "1h 12m"
 */
export function fmtDuration(s) {
	if (s == null || isNaN(s)) return '—';
	const mins = Math.round(s / 60);
	if (mins < 60) return `${mins} min`;
	const h = Math.floor(mins / 60);
	const m = mins % 60;
	return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

/**
 * Format a distance in metres to a human-readable string.
 * @param {number} m
 * @returns {string} e.g. "450 m" or "12.3 km"
 */
export function fmtDistance(m) {
	if (m == null || isNaN(m)) return '—';
	if (m < 1000) return `${Math.round(m)} m`;
	return `${(m / 1000).toFixed(1)} km`;
}

/**
 * Look up remaining ETA by snapping device position to the nearest route coord.
 *
 * @param {number[][]} coords      – route geometry [lon, lat, ?z] array
 * @param {number[]}   etaProfile  – parallel array: seconds remaining from each coord
 * @param {[number, number]} deviceLonLat – current [lon, lat]
 * @returns {number|null} seconds remaining, or null if inputs are invalid
 */
export function nearestCoordEta(coords, etaProfile, deviceLonLat) {
	if (!coords || !etaProfile || coords.length !== etaProfile.length) return null;

	let bestIdx = 0,
		bestDist = Infinity;
	for (let i = 0; i < coords.length; i++) {
		const dx = coords[i][0] - deviceLonLat[0];
		const dy = coords[i][1] - deviceLonLat[1];
		const d = dx * dx + dy * dy; // squared, fine for argmin
		if (d < bestDist) {
			bestDist = d;
			bestIdx = i;
		}
	}
	return etaProfile[bestIdx] ?? null;
}

/**
 * Format the ETA confidence bounds as a "+X / -Y min" string.
 * Returns null if bounds are unavailable or both deltas are zero.
 *
 * @param {number} eta_s
 * @param {number|null} eta_min_s
 * @param {number|null} eta_max_s
 * @returns {string|null}
 */
export function fmtBounds(eta_s, eta_min_s, eta_max_s) {
	if (eta_min_s == null || eta_max_s == null || eta_s == null) return null;
	const plus = Math.round((eta_max_s - eta_s) / 60);
	const minus = Math.round((eta_s - eta_min_s) / 60);
	if (plus === 0 && minus === 0) return null;
	return `+${plus} / -${minus} min`;
}

// ── Internal ──────────────────────────────────────────────────────────────────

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
