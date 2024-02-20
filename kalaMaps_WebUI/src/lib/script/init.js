import { get } from 'svelte/store';
import { viewStateStore, sessionData, authorizedNetwork } from "../store.js";
import { kalaMapLayerSettings } from '../DeckGL/kalaMapsConfig.js';
import { openTRCWebSocket } from "./traccar_ws";

function initDeckGLView() {
    
    // Check if the network is authorized
    authorizedNetworkCheck();
    
    // Get the current session data
    const currentSession = get(sessionData);
    console.log('calling authorizedNetworkCheck from initDeckGLView');
    authorizedNetworkCheck();

    // Object to store the updates
    let updates = {};

    // Conditionally adding properties if they exist and have a value
    if (currentSession.longitude !== undefined && currentSession.longitude !== 0) updates.longitude = currentSession.longitude;
    if (currentSession.latitude !== undefined && currentSession.latitude !== 0) updates.latitude = currentSession.latitude;
    if (currentSession.zoom !== undefined && currentSession.zoom !== 0) updates.zoom = currentSession.zoom;    
    console.log('Updates', currentSession.longitude, currentSession.latitude, currentSession.zoom, updates);
    // Update viewStateStore only if there are properties to update
    if (Object.keys(updates).length > 0) {
        viewStateStore.update(currentViewState => ({ ...currentViewState, ...updates }));
    }

        // Initialize the WebSocket connection
    openTRCWebSocket();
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


export { initDeckGLView, authorizedNetworkCheck };

