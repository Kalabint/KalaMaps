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

// Per-route ETA info (index matches routeLayerData)
export const routeInfo = writable<{
	duration: number;           // OSRM duration in seconds
	distance: number;           // OSRM distance in metres
	coords: number[][];         // full route geometry [lon, lat, z]
	eta_s: number | null | undefined;
	eta_min_s: number | null;
	eta_max_s: number | null;
	p50_speed_kmh: number | null;
	confidence: number | null;
	eta_profile: number[] | null; // seconds remaining at each coord index (from fuposta)
}[]>([]);

// Last used start/end for re-routing on profile/alternatives change
export const routeEndpoints = writable<{ start: [number, number]; end: [number, number] } | null>(null);

// Wall-clock timestamp (Date.now()) when the current route was activated
export const routeActivatedAt = writable<number | null>(null);

// Future path prediction segments from /api/predict-path
export const futurePathData = writable<{ path: number[][]; speed_kmh: number }[]>([]);
