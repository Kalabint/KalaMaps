import { writable } from 'svelte/store';

export interface ViewState {
	longitude: number;
	latitude: number;
	zoom: number;
	pitch: number;
	bearing: number;
	transitionDuration?: number;
	transitionEasing?: (t: number) => number;
	transitionInterpolator?: any;
	transitionInterruption?: string;
	followStateChanged?: boolean;
	// Allow for future parameters
	[key: string]: number | boolean | undefined | ((t: number) => number) | any;
}

// Initialize with default values
export const viewStateStore = writable<ViewState>({
	longitude: 0,
	latitude: 0,
	zoom: 10,
	pitch: 0,
	bearing: 0
});
