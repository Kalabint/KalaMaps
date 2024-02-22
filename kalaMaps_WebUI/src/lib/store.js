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

export const sessionData = writable({});
// Define the store with initial structure
export const LiveData = writable({
    devices: [],
    positions: [],
    events: []
  });
export const deviceData = writable({});
export const authorizedNetwork = writable(false);

export const followDevice = writable(null);