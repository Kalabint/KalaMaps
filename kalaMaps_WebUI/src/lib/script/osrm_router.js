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

    const profile = 'car'; // foot, car, bike
    
    const osrmUrl = `https://routing.openstreetmap.de/routed-${profile}/route/v1/${profile}/${start.join(',')};${end.join(',')}?alternatives=2&overview=full&geometries=geojson`;

    try {
        const response = await fetch(osrmUrl);
        const data = await response.json();
        
        const zOffset = 1; // Define the Z offset value here

        // Create a layer for each route with Z offset
        const routeLayers = data.routes.map((route, index) => {
            // Adjust each coordinate to add a Z offset
            const adjustedCoordinates = route.geometry.coordinates.map(coord => [...coord, zOffset]);

            return {
                id: `route-layer-${index}`,
                data: [{ path: adjustedCoordinates }],
                widthMaxPixels: 10,
                widthScale: 5,
                widthMinPixels: 5,
                getColor: index === 0 ? [255, 50, 50] : 
                          index === 1 ? [100, 50, 255] : 
                          index === 2 ? [50, 255, 50] :
                                        [255, 255, 100],
                pickable: true,
                billboard: true,
                capRounded: true,
                jointRounded: true
            };
        });

        // Update the store with the new route layer configurations
        routeLayerData.set(routeLayers);
    } catch (error) {
        console.error('Error querying OSRM:', error);
        routeLayerData.set([]); // Reset or handle error state as needed
    }
}

