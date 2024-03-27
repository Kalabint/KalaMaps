import { get } from 'svelte/store';
import { sessionData, authorizedNetwork, deviceData, selectedDeviceIDs } from "../store.js";
import { kalaMapLayerSettings, viewStateStore } from '../DeckGL/kalaMapsConfig.js';
import { openTRCWebSocket } from "./traccar_ws";
import { easeSinOut } from 'd3-ease';
import { FlyToInterpolator } from '@deck.gl/core';

function initDeckGLView() {
   
    // Check if the network is authorized
    authorizedNetworkCheck();
    
    // Get the current session data
    const currentSession = get(sessionData);

    // Object to store the updates
    let updates = {};

    // Conditionally adding properties if they exist and have a value
    if (currentSession.longitude !== undefined && currentSession.longitude !== 0) updates.longitude = currentSession.longitude;
    if (currentSession.latitude !== undefined && currentSession.latitude !== 0) updates.latitude = currentSession.latitude;
    if (currentSession.zoom !== undefined && currentSession.zoom !== 0) updates.zoom = currentSession.zoom;

    // Always add these properties for transitioning
    //updates.transitionDuration = 3000;
    //updates.transitionEasing = easeSinOut; 
    //updates.transitionInterpolator = new FlyToInterpolator({speed: 1.5});
    //updates.transitionInterruption = 'IGNORE';
    
    // Update viewStateStore only if there are properties to update
    if (Object.keys(updates).length > 0) {
        viewStateStore.update(currentViewState => ({ ...currentViewState, ...updates }));
    }
    openTRCWebSocket();
}

function selectedAllDeviceIDs() {
    // Initialize the WebSocket connection
    const allDeviceIds = Object.values(get(deviceData)).map(device => device.deviceId);
    selectedDeviceIDs.set(allDeviceIds);
    console.log("AllIds: ", allDeviceIds);
    const tmp = get(deviceData);
    console.log(tmp);
}


function authorizedNetworkCheck() {
    fetch('https://media.example.com/kalaMaps/geoserver/KalaMaps/wms')
        .then(response => {
            if (response.ok) {
                console.log('GeoServer is up and running');
                authorizedNetwork.set(true);
            } else {
                console.log('GeoServer is down');
                authorizedNetwork.set(false);
            }
        })
        .catch(error => {
            // More specific error handling could be implemented here
            console.error('Network error occurred:', error.message);
            authorizedNetwork.set(false);
        });
}

export { initDeckGLView, authorizedNetworkCheck, selectedAllDeviceIDs };

