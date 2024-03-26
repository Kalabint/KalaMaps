// store.js
import { writable } from 'svelte/store';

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
export const websocket_connection_lost = writable(false);
export const selectedDeviceIDs = writable([]);