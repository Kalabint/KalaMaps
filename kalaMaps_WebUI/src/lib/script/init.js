import { get } from 'svelte/store';
import { viewStateStore, sessionData } from "../store.js";

function initDeckGLView() {
    const currentSession = get(sessionData);
    console.log('Session init', currentSession);

    // Object to store the updates
    let updates = {};

    // Conditionally adding properties if they exist and have a value
    if (currentSession.longitude !== 0) updates.longitude = currentSession.longitude;
    if (currentSession.latitude !== 0) updates.latitude = currentSession.latitude;
    if (currentSession.zoom !== 0 ) updates.zoom = currentSession.zoom;
    console.log('Updates', currentSession.longitude, currentSession.latitude, currentSession.zoom, updates);

    // Update viewStateStore only if there are properties to update
    if (Object.keys(updates).length > 0) {
        viewStateStore.update(currentViewState => ({ ...currentViewState, ...updates }));
    }
}

export { initDeckGLView };
