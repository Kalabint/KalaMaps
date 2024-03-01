import { writable, derived, get } from 'svelte/store';
import { scatterplot_data, iconLayer_data, routeLayerData, routePoints } from '../DeckGL/kalaMapsConfig.js';
import { LiveData, followDevice } from '../store.js'


let startPoint = null;
let endPoint = null;
let routeLayer = null;

export function handleMapClick(info, event) {
    const { coordinate } = info;
    console.log('Clicked coordinates: Longitude: ', coordinate[0], 'Latitude: ', coordinate[1]);
  
    const $followDevice = get(followDevice);

    // If a device is being followed and startPoint is not set, use the device's current location as the start
    if ($followDevice && !startPoint) {
        const $LiveData = get(LiveData);
        console.log("Taking positions of followed device as Start...");
        const latestPosition = Object.values($LiveData.positions).find(position => position.deviceId === $followDevice);

        if (latestPosition) {
            const start = [latestPosition.longitude, latestPosition.latitude];
            queryOSRMAndDisplayRoute(start, coordinate); // Immediately query OSRM using the device's location as start and clicked location as end
        }
    } else if (!startPoint) {
        // If no device is being followed, set the first click as the start point
        startPoint = coordinate;
        routePoints.set([coordinate]); // Set as start point
    } else {
        // If a start point is already set, use the second click as the end point and query for a route
        endPoint = coordinate;
        routePoints.update(points => [...points, coordinate]); // Add as end point
        queryOSRMAndDisplayRoute(startPoint, endPoint);
        startPoint = null; // Reset for next route
    }
}

  async function queryOSRMAndDisplayRoute(manualStart, end) {

    const $LiveData = get(LiveData);
    const $followDevice = get(followDevice);
    let start = manualStart; // Default to manually clicked start location

    // If a device is being followed, override the start location with the device's latest position
    if ($followDevice) {
        console.log("Taking start positions of ", followDevice, " as Start...");
        const latestPosition = Object.values($LiveData.positions).find(position => position.deviceId === $followDevice);
        if (latestPosition) {
            start = [latestPosition.longitude, latestPosition.latitude];
        }
    }



    const profile = 'foot'; // foot, car, bike
    const osrmUrl = `https://router.project-osrm.org/route/v1/${profile}/${start.join(',')};${end.join(',')}?alternatives=2&overview=full&geometries=geojson`;



    try {
        const response = await fetch(osrmUrl);
        const data = await response.json();
        
        // Create a layer for each route
        const routeLayers = data.routes.map((route, index) => ({
            id: `route-layer-${index}`,
            data: [{ path: route.geometry.coordinates }],
            widthMaxPixels: 10,
            widthScale: 5,
            widthMinPixels: 5,
            getColor: index === 0 ? [255, 100, 100] : [100, 100, 255], // Differentiate the main and alternative routes by color
            pickable: true,
        }));

        // Update the store with the new route layer configurations
        routeLayerData.set(routeLayers);
    } catch (error) {
        console.error('Error querying OSRM:', error);
        routeLayerData.set([]); // Reset or handle error state as needed
    }
}
