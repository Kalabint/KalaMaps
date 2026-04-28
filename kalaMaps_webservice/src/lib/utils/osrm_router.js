import { get } from 'svelte/store';
import { routingMode } from '$lib/stores/ui';
import {
	routeLayerData,
	routePoints,
	routeInfo,
	routeActivatedAt,
	LiveData,
	followDevice
} from '$lib/stores/shared';

export function handleMapClick(info, event) {
	const isRouting = get(routingMode);
	if (!isRouting) return;

	const { coordinate } = info;
	const followedDeviceId = get(followDevice);
	const $LiveData = get(LiveData);

	if (followedDeviceId !== null && $LiveData.positions[followedDeviceId]?.position) {
		const start = $LiveData.positions[followedDeviceId].position;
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
 * Queries OSRM for a route, renders it, then fires /api/route-eta to fetch
 * the historical ETA from the fuposta service.
 *
 * @param {[number, number]} start  [lon, lat]
 * @param {[number, number]} end    [lon, lat]
 */
export async function queryOSRMAndDisplayRoute(start, end) {
	const profile = 'car';
	const osrmUrl =
		`https://routing.openstreetmap.de/routed-${profile}/route/v1/${profile}/` +
		`${start.join(',')};${end.join(',')}?alternatives=2&overview=full&geometries=geojson`;

	try {
		const response = await fetch(osrmUrl);
		const data     = await response.json();
		const zOffset  = 1;

		const routeLayers = data.routes.map((route, index) => {
			const adjustedCoords = route.geometry.coordinates.map((c) => [...c, zOffset]);
			return {
				id:            `route-layer-${index}`,
				data:          [{ path: adjustedCoords }],
				getPath:       (d) => d.path,
				widthMaxPixels: 10,
				widthScale:    5,
				widthMinPixels: 5,
				getColor:
					index === 0 ? [255, 50, 50]  :
					index === 1 ? [100, 50, 255] :
					index === 2 ? [50, 255, 50]  :
					              [255, 255, 100],
				pickable:     true,
				capRounded:   true,
				jointRounded: true
			};
		});

		// Populate routeInfo with OSRM data immediately (ETA filled in async below)
		const initialInfo = data.routes.map((route, index) => ({
			duration:      route.duration,
			distance:      route.distance,
			coords:        route.geometry.coordinates.map((c) => [...c, zOffset]),
			eta_s:         null,
			eta_min_s:     null,
			eta_max_s:     null,
			p50_speed_kmh: null,
			confidence:    null
		}));

		routeLayerData.set(routeLayers);
		routeInfo.set(initialInfo);
		routeActivatedAt.set(Date.now());

		// Fire ETA request for the primary route (async — updates routeInfo[0] when done)
		if (data.routes.length > 0) {
			_fetchRouteEta(
				data.routes[0].geometry.coordinates,
				data.routes[0].duration,
				data.routes[0].distance
			);
		}
	} catch (err) {
		console.error('OSRM query failed:', err);
		routeLayerData.set([]);
		routeInfo.set([]);
		routeActivatedAt.set(null);
	}
}

async function _fetchRouteEta(coords, osrm_duration_s, osrm_distance_m) {
	try {
		const res = await fetch('/api/route-eta', {
			method:  'POST',
			headers: { 'Content-Type': 'application/json' },
			body:    JSON.stringify({ coords, osrm_duration_s, osrm_distance_m })
		});
		if (!res.ok) {
			routeInfo.update((info) => {
				if (!info.length) return info;
				const updated = [...info];
				updated[0] = { ...updated[0], eta_s: undefined };
				return updated;
			});
			return;
		}

		const eta = await res.json();

		routeInfo.update((info) => {
			if (!info.length) return info;
			const updated = [...info];
			updated[0] = {
				...updated[0],
				eta_s:         eta.eta_s,
				eta_min_s:     eta.eta_min_s,
				eta_max_s:     eta.eta_max_s,
				p50_speed_kmh: eta.p50_speed_kmh,
				confidence:    eta.confidence,
				eta_profile:   eta.eta_profile ?? null,
			};
			return updated;
		});
	} catch {
		// ETA unavailable — panel shows OSRM duration only
	}
}
