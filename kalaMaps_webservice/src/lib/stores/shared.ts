import { writable } from 'svelte/store';

// --- Live Data Stores ---

// Holds raw data from WebSocket
export const LiveData = writable<{
	devices: { [key: number]: any };
	positions: { [key: number]: any };
	events: any[];
}>({ devices: {}, positions: {}, events: [] });

// Holds supplementary device data (e.g., from initial API load)
export const deviceData = writable<{ [key: number]: any }>({});

// Flag for WebSocket connection status
export const websocket_connection_lost = writable<boolean>(false);

// ID of the device to follow, or null
export const followDevice = writable<number | null>(null);

// --- Deck.gl Layer Data Stores ---

// Data formatted for ScatterplotLayer (example)
export const scatterplot_data = writable<any[]>([]);

// Data formatted for IconLayer (example)
export const iconLayer_data = writable<any[]>([]);

// Data formatted for the route PathLayer
export const routeLayerData = writable<any[]>([]);

// Points for the OSRM route query
export const routePoints = writable<any[]>([]);
