// store.js
import { writable } from 'svelte/store';

// Initializes the store with the default map center and zoom level
export const viewStateStore = writable({
    longitude: 8.5403,
    latitude: 47.378,
    zoom: 15,
    maxZoom: 25,
    pitch: 0,
    bearing: 0
});

// Initializes the store with `false`, indicating that the overlay is initially hidden
export const isOpen = writable(false);
export const isAuthenticated = writable(false);

export const key = "userContext";
export const initialValue = null;
export const userFeedback = writable("");

export const userData = writable({});
export const sessionToken = writable('');