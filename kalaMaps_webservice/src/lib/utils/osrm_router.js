import { get } from 'svelte/store';
import { env } from '$env/dynamic/public';
import { statsAccess } from '$lib/stores/statsAccess';
import { routingMode, routeProfile, routeAlternatives, editingEndpoint } from '$lib/stores/ui';
import {
	routeLayerData,
	routePoints,
	routeInfo,
	routeActivatedAt,
	routeEndpoints,
	routingError,
	LiveData,
	followDevice
} from '$lib/stores/shared';

/**
 * @typedef {{ duration: number, distance: number, geometry: { coordinates: number[][] },
 *   legs: { annotation?: { speed?: number[] } }[] }} OsrmRoute
 */

/**
 * @param {{ coordinate: [number, number] }} info  deck.gl picking info
 * @param {unknown} _event
 */
export function handleMapClick(info, _event) {
	const { coordinate } = info;

	// Endpoint editing takes priority over normal routing mode
	const editing = get(editingEndpoint);
	if (editing) {
		const eps = get(routeEndpoints);
		if (eps) {
			editingEndpoint.set(null);
			if (editing === 'start') {
				queryOSRMAndDisplayRoute(coordinate, eps.end);
			} else {
				queryOSRMAndDisplayRoute(eps.start, coordinate);
			}
		}
		return;
	}

	const isRouting = get(routingMode);
	if (!isRouting) return;

	const followedDeviceId = get(followDevice);
	const $LiveData = get(LiveData);

	const followedPos = followedDeviceId !== null ? $LiveData.positions[followedDeviceId] : null;
	if (followedPos?.latitude != null) {
		/** @type {[number, number]} */
		const start = [followedPos.longitude, followedPos.latitude];
		queryOSRMAndDisplayRoute(start, coordinate);
		routePoints.set([]);
	} else {
		const currentPoints = get(routePoints);
		if (currentPoints.length === 0) {
			routePoints.set([coordinate]);
		} else {
			const start = currentPoints[0];
			queryOSRMAndDisplayRoute(start, coordinate);
			routePoints.set([]);
		}
	}
}

/**
 * Pure OSRM query for the current routeProfile store: returns the routes and
 * touches NO shared route stores (stats tools call this directly; the map
 * page's queryOSRMAndDisplayRoute builds on it). Throws on an OSRM error
 * response so callers keep a single failure path.
 *
 * @param {[number, number]} start  [lon, lat]
 * @param {[number, number]} end    [lon, lat]
 * @param {number} [alternatives]   requested OSRM alternatives (0 = primary only)
 * @returns {Promise<OsrmRoute[]>}
 */
export async function queryOSRMRoute(start, end, alternatives = 0) {
	const profile = get(routeProfile);
	// Profiles car, bike, foot, each at <base>/routed-<profile>/route/v1/<profile>/
	const base = env.PUBLIC_OSRM_BASE_URL;
	if (!base) throw new Error('Routing is not configured: set PUBLIC_OSRM_BASE_URL.');
	const osrmUrl =
		`${base.replace(/\/$/, '')}/routed-${profile}/route/v1/${profile}/` +
		`${start.join(',')};${end.join(',')}?alternatives=${alternatives}&overview=full&geometries=geojson&annotations=speed`;
	const response = await fetch(osrmUrl);
	/** @type {{ routes?: OsrmRoute[], message?: string }} */
	const data = await response.json();
	if (!Array.isArray(data.routes)) throw new Error(data.message ?? 'OSRM returned no routes');
	return data.routes;
}

/**
 * Swap start/end and re-plan. Direction bins flip with the heading, so the
 * route's stats (ETA, route-analysis charts) legitimately differ per direction.
 */
export function reverseRoute() {
	const eps = get(routeEndpoints);
	if (eps) queryOSRMAndDisplayRoute(eps.end, eps.start);
}

/**
 * Queries OSRM for a route, renders it, then fires /api/route-eta to fetch
 * the historical ETA from the fuposta service.
 *
 * @param {[number, number]} start  [lon, lat]
 * @param {[number, number]} end    [lon, lat]
 */
export async function queryOSRMAndDisplayRoute(start, end) {
	const alts = get(routeAlternatives) ? 2 : 0;
	routeEndpoints.set({ start, end });

	try {
		const routes = await queryOSRMRoute(start, end, alts);
		const zOffset = 1;

		const routeLayers = routes.map((route, index) => {
			const adjustedCoords = route.geometry.coordinates.map((c) => [...c, zOffset]);
			return {
				id: `route-layer-${index}`,
				data: [{ path: adjustedCoords }],
				getPath: (/** @type {{ path: number[][] }} */ d) => d.path,
				widthMaxPixels: 10,
				widthScale: 5,
				widthMinPixels: 5,
				getColor:
					index === 0
						? [255, 50, 50]
						: index === 1
							? [100, 50, 255]
							: index === 2
								? [50, 255, 50]
								: [255, 255, 100],
				pickable: true,
				capRounded: true,
				jointRounded: true
			};
		});

		// Populate routeInfo with OSRM data immediately (ETA filled in async below)
		const initialInfo = routes.map((/** @type {OsrmRoute} */ route) => ({
			duration: route.duration,
			distance: route.distance,
			coords: route.geometry.coordinates.map((c) => [...c, zOffset]),
			// annotation.speed is m/s per coordinate pair; legs concatenate to coords.length - 1.
			speed_kmh: route.legs.flatMap((l) => l.annotation?.speed ?? []).map((v) => v * 3.6),
			eta_s: null,
			eta_min_s: null,
			eta_max_s: null,
			p50_speed_kmh: null,
			confidence: null,
			eta_profile: null
		}));

		routeLayerData.set(routeLayers);
		routeInfo.set(initialInfo);
		routeActivatedAt.set(Date.now());
		routingError.set(null);

		// Fire ETA request for the primary route (async — updates routeInfo[0] when done)
		if (routes.length > 0) {
			_fetchRouteEta(routes[0].geometry.coordinates, routes[0].duration, routes[0].distance);
		}
	} catch (err) {
		console.error('OSRM query failed:', err);
		routeLayerData.set([]);
		routeInfo.set([]);
		routeEndpoints.set(null);
		routeActivatedAt.set(null);
		routingError.set(err instanceof Error ? err.message : String(err));
	}
}

/**
 * Re-runs the last route with the current profile / alternatives settings.
 * No-op if no endpoints are stored yet.
 */
export function rerouteWithCurrentSettings() {
	const eps = get(routeEndpoints);
	if (!eps) return;
	queryOSRMAndDisplayRoute(eps.start, eps.end);
}

/** The route panel's ETA column settles on 'unavail.' (eta_s undefined, not the null seed). */
function markEtaUnavailable() {
	routeInfo.update((info) => {
		if (!info.length) return info;
		const updated = [...info];
		updated[0] = { ...updated[0], eta_s: undefined };
		return updated;
	});
}

/**
 * @param {number[][]} coords
 * @param {number} osrm_duration_s
 * @param {number} osrm_distance_m
 */
async function _fetchRouteEta(coords, osrm_duration_s, osrm_distance_m) {
	// The ETA reads the fleet-wide statistics: without a device grant the server says 403.
	// Skip the doomed request, but settle the same way a refusal does: eta_s = undefined
	// ('unavail.'), not the null seed that the panel shows as 'fetching…' for good.
	if (!get(statsAccess)) return markEtaUnavailable();
	try {
		const res = await fetch('/api/route-eta', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ coords, osrm_duration_s, osrm_distance_m })
		});
		if (!res.ok) return markEtaUnavailable();

		const eta = await res.json();

		routeInfo.update((info) => {
			if (!info.length) return info;
			const updated = [...info];
			updated[0] = {
				...updated[0],
				eta_s: eta.eta_s,
				eta_min_s: eta.eta_min_s,
				eta_max_s: eta.eta_max_s,
				p50_speed_kmh: eta.p50_speed_kmh,
				confidence: eta.confidence,
				eta_profile: eta.eta_profile ?? null
			};
			return updated;
		});
	} catch {
		// ETA unavailable — panel shows OSRM duration only
	}
}
