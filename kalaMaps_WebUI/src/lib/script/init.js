import { get } from 'svelte/store';
import { sessionData, authorizedNetwork, deviceData, selectedDeviceIDs } from "../store.js";
import { kalaMapLayerSettings, viewStateStore } from '../DeckGL/kalaMapsConfig.js';
import { openTRCWebSocket } from "./traccar_ws";
import { easeSinOut } from 'd3-ease';
import { FlyToInterpolator } from '@deck.gl/core';
import { getInitialViewStateFromURL, initializeViewStateSubscription } from './viewstateXurl'; // Import the helper module

function initDeckGLView() {
    // Check if the network is authorized
    authorizedNetworkCheck();

    // Get the initial viewState from URL if available
    const initialViewStateFromURL = getInitialViewStateFromURL();

    // Init URL Updater
    initializeViewStateSubscription();

    // Get the current session data
    const currentSession = get(sessionData);

    // Get the initial viewState from viewStateStore if URL and session data are not available
    let initialViewStateFromStore = get(viewStateStore);

    // Object to store the updates
    let updates = {};

    // Order: URL parameters, session data, existing viewStateStore values
    updates = {
        longitude: initialViewStateFromURL.longitude || currentSession.longitude || initialViewStateFromStore.longitude,
        latitude: initialViewStateFromURL.latitude || currentSession.latitude || initialViewStateFromStore.latitude,
        zoom: initialViewStateFromURL.zoom || currentSession.zoom || initialViewStateFromStore.zoom,
        pitch: initialViewStateFromURL.pitch || currentSession.pitch || initialViewStateFromStore.pitch,
        bearing: initialViewStateFromURL.bearing || currentSession.bearing || initialViewStateFromStore.bearing,
    };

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
    return fetch('https://media.example.com/kalaMaps/geoserver/KalaMaps/wms', {
        credentials: 'include'  // This will ensure cookies are included in the request
    })
    .then(response => {
        if (response.ok) {
            console.log('GeoServer is up and running');
            authorizedNetwork.set(true);
        } else {
            console.log(`GeoServer is down, status: ${response.status}`);
            authorizedNetwork.set(false);
        }
    })
    .catch(error => {
        console.error('Network error occurred:', error.message);
        authorizedNetwork.set(false);
    });
}


export { initDeckGLView, authorizedNetworkCheck, selectedAllDeviceIDs };

let previousConfigJSON = ""; // Initial empty JSON representation of the previous config

setInterval(() => {
    const currentConfig = get(kalaMapLayerSettings);
    const selectedIDs = get(selectedDeviceIDs).join(',');
    // Add selectedDeviceIDs to the currentConfig for comparison and hashing
    const currentConfigWithIDs = { ...currentConfig, selectedIDs };

    const currentConfigJSON = JSON.stringify(currentConfigWithIDs);

    if (currentConfigJSON !== previousConfigJSON) {
        const unixTimestamp = Math.floor(Date.now() / 1000);
        if (currentConfig && currentConfig.GEOSERVER) {
            Object.values(currentConfig.GEOSERVER).forEach(config => {
                if (config.deckgl && config.deckgl.id) {
                    // Append Unix timestamp to deckgl.id
                    config.deckgl.id = `${config.deckgl.id.split('-')[0]}-${unixTimestamp}`;
                }
            });
            // Update the previousConfigJSON with the current one for the next comparison
            previousConfigJSON = JSON.stringify({ ...currentConfig, selectedIDs });

            // Since the object was modified, update the Svelte store if necessary
            // kalaMapLayerSettings.set(currentConfig); // Uncomment if direct setting is appropriate or use update method
        }
    }
}, 1000);
