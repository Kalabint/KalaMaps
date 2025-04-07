import { writable } from 'svelte/store';

export interface ViewState {
    longitude: number;
    latitude: number;
    zoom: number;
    pitch: number;
    bearing: number;
    // Add any future parameters here
    [key: string]: number | undefined;  // Allow for future numeric parameters
}

// Initialize with default values
export const viewStateStore = writable<ViewState>({
    longitude: 0,
    latitude: 0,
    zoom: 10,
    pitch: 0,
    bearing: 0
}); 