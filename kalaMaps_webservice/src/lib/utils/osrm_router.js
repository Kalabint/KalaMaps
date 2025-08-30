import { get } from 'svelte/store';
import { routingMode } from '$lib/stores/ui';
import { routeLayerData, routePoints, LiveData, followDevice } from '$lib/stores/shared';



let routeLayer = null;

export function handleMapClick(info, event) {
	const isRouting = get(routingMode);
	if (!isRouting) return;

	const { coordinate } = info;
	const followedDeviceId = get(followDevice);
	const $LiveData = get(LiveData);

	// If a device is being followed, use its position as the start point.
	if (followedDeviceId !== null && $LiveData.positions[followedDeviceId]?.position) {
		const start = $LiveData.positions[followedDeviceId].position;
		const end = coordinate; // The click location is the destination.

		console.log(`Routing from followed device at ${start} to ${end}`);
		routePoints.set([start, end]);
		queryOSRMAndDisplayRoute(start, end);
		// Since we are creating a new route, clear any old multi-step points
		routePoints.set([]);
	} else {
		// Standard two-click routing if no device is followed.
		const currentPoints = get(routePoints);
		if (currentPoints.length === 0) {
			// First click: Set the start point
			routePoints.set([coordinate]);
			console.log('Start point set. Waiting for end point...');
		} else {
			// Second click: Set the end point and query for the route
			const start = currentPoints[0];
			const end = coordinate;
			routePoints.set([start, end]);
			console.log(`End point set. Querying route from ${start} to ${end}`);
			queryOSRMAndDisplayRoute(start, end);

			// Reset points for the next route calculation
			routePoints.set([]);
		}
	}
}




/**
 * Queries OSRM for a route and updates the map layer.
 * @param {[number, number]} start - The starting coordinates [longitude, latitude].
 * @param {[number, number]} end - The ending coordinates [longitude, latitude].
 */
export async function queryOSRMAndDisplayRoute(start, end) {
	console.log(`Querying OSRM for route between ${start} and ${end}`);

	const profile = 'car'; // foot, car, bike
	const osrmUrl = `https://routing.openstreetmap.de/routed-${profile}/route/v1/${profile}/${start.join(',')};${end.join(',')}?alternatives=2&overview=full&geometries=geojson`;

	console.log(`Fetching OSRM URL: ${osrmUrl}`);

    try {
        const response = await fetch(osrmUrl);
        const data = await response.json();
        console.log('OSRM API Response:', JSON.stringify(data, null, 2));
        
        const zOffset = 1; // Define the Z offset value here

        // Create a layer for each route with Z offset
        const routeLayers = data.routes.map((route, index) => {
            // Adjust each coordinate to add a Z offset
            const adjustedCoordinates = route.geometry.coordinates.map(coord => [...coord, zOffset]);

            return {
                id: `route-layer-${index}`,
                data: [{ path: adjustedCoordinates }],
                getPath: (d) => d.path, // Tell the PathLayer how to access the coordinates
                widthMaxPixels: 10,
                widthScale: 5,
                widthMinPixels: 5,
                getColor: index === 0 ? [255, 50, 50] : 
                          index === 1 ? [100, 50, 255] : 
                          index === 2 ? [50, 255, 50] : 
                                        [255, 255, 100],
                pickable: true,
                capRounded: true,
                jointRounded: true
            };
        });

        console.log('Generated Route Layers Config:', JSON.stringify(routeLayers, null, 2));

        // Update the store with the new route layer configurations
        routeLayerData.set(routeLayers);
    } catch (error) {
        console.error('Error querying OSRM:', error);
        routeLayerData.set([]); // Reset or handle error state as needed
    }
}
