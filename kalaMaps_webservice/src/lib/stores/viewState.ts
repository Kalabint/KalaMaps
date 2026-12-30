import { writable } from 'svelte/store';

export interface ViewState {
	longitude: number;
	latitude: number;
	zoom: number;
	pitch: number;
	bearing: number;
	transitionDuration?: number;
	transitionEasing?: (t: number) => number;
	transitionInterruption?: string;
	// Allow for future parameters
	[key: string]: number | boolean | string | undefined | ((t: number) => number);
}

// Initialize with default values
export const viewStateStore = writable<ViewState>({
	longitude: 0,
	latitude: 0,
	zoom: 10,
	pitch: 0,
	bearing: 0
});

type Camera = Pick<ViewState, 'longitude' | 'latitude' | 'zoom' | 'pitch' | 'bearing'>;

/** Reads the map on screen; MapShell hands it over. */
let onScreen: (() => Camera) | null = null;

/** Returns the release, which leaves a map that has taken over in place. */
export function registerCamera(read: () => Camera): () => void {
	onScreen = read;
	return () => {
		if (onScreen === read) onScreen = null;
	};
}

/**
 * Writes the camera as it is now into the store, for a change of page. The store lags
 * the map: a follow writes the centre and the heading, never the tilt, and a gesture
 * is written when it ends.
 */
export function commitViewState(): void {
	if (onScreen) viewStateStore.update((v) => ({ ...v, ...onScreen!() }));
}
