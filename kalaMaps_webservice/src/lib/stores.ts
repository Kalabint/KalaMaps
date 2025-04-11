import { writable } from 'svelte/store';
import type { ViewState } from '@deck.gl/core';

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

// --- View State Store ---

// Re-export or define viewStateStore if not already globally available
// This might come from your DeckGL config or a dedicated view state module

// Example definition if needed:
// export const viewStateStore = writable<Partial<ViewState>>({
//     longitude: 0,
//     latitude: 0,
//     zoom: 2,
//     pitch: 0,
//     bearing: 0
// });

// Re-exporting from DeckGL config is likely better if it exists there:
// export { viewStateStore } from '$lib/DeckGL/kalaMapsConfig'; // Adjust path as needed

// IMPORTANT: Ensure viewStateStore is correctly defined/exported somewhere 
// accessible to both deviceFollower.js and your map page/DeckGL component. 