import { browser } from '$app/environment';
import { get } from 'svelte/store';
import { viewStateStore, type ViewState } from '$lib/stores/viewState';
import { urlSlice } from '$lib/utils/urlState';

const cameraUrl = urlSlice('camera');

// Configuration for URL updates
const CONFIG = {
	// Define which parameters should be included in URL (literal tuple so
	// indexing ViewState / thresholds with an element typechecks)
	urlParams: ['longitude', 'latitude', 'zoom', 'pitch', 'bearing'] as const,
	// Minimum change thresholds before updating URL
	thresholds: {
		longitude: 0.0001,
		latitude: 0.0001,
		zoom: 0.01,
		pitch: 1,
		bearing: 1
	},
	// Debounce delay in milliseconds
	debounceDelay: 5000
};

let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let lastViewState: ViewState | null = null;

export function cancelPendingUrlUpdate(): void {
	if (debounceTimer) {
		clearTimeout(debounceTimer);
		debounceTimer = null;
	}
}

/** Write the current view state to the URL immediately, bypassing the debounce. */
export function flushViewStateToUrl(viewState: ViewState): void {
	if (!browser) return;
	cancelPendingUrlUpdate();
	cameraUrl.write(cameraPatch(viewState));
	lastViewState = { ...viewState };
}

/** The camera's keys only; the rest of the query belongs to the page. */
export function cameraPatch(viewState: ViewState): Record<string, string | null> {
	const patch: Record<string, string | null> = {};
	for (const param of CONFIG.urlParams) {
		const value = viewState[param];
		patch[param] = typeof value === 'number' ? value.toString() : null;
	}
	return patch;
}

function hasSignificantChange(newState: ViewState, oldState: ViewState): boolean {
	return CONFIG.urlParams.some((param) => {
		const threshold = CONFIG.thresholds[param] || 0;
		return Math.abs((newState[param] as number) - (oldState[param] as number)) > threshold;
	});
}

export function updateURL(viewState: ViewState): void {
	if (!browser) return;

	if (debounceTimer) clearTimeout(debounceTimer);
	debounceTimer = setTimeout(() => {
		if (!lastViewState || hasSignificantChange(viewState, lastViewState)) {
			cameraUrl.write(cameraPatch(viewState));
			lastViewState = { ...viewState };
		}
	}, CONFIG.debounceDelay);
}

export function getInitialViewState(defaultState: ViewState): ViewState {
	if (!browser) return defaultState;

	try {
		const camera = cameraUrl.read();
		const urlState: Partial<ViewState> = {};

		CONFIG.urlParams.forEach((param) => {
			const value = camera[param];
			if (value !== null) {
				const numValue = parseFloat(value);
				if (!isNaN(numValue)) {
					urlState[param] = numValue;
				}
			}
		});

		if (urlState.longitude === 0 && urlState.latitude === 0) {
			delete urlState.longitude;
			delete urlState.latitude;
			delete urlState.zoom;
		}

		// No camera in the URL → keep the last in-session camera (ViewportManager
		// writes every move into viewStateStore), so map ↔ statistics navigation
		// stays where the user was. 0/0 = the store's never-written sentinel.
		if (urlState.longitude === undefined && urlState.latitude === undefined) {
			const last = get(viewStateStore);
			if (last.longitude !== 0 || last.latitude !== 0) {
				return {
					...defaultState,
					longitude: last.longitude,
					latitude: last.latitude,
					zoom: last.zoom,
					pitch: last.pitch,
					bearing: last.bearing
				};
			}
		}

		return { ...defaultState, ...urlState };
	} catch (error) {
		console.warn('Error parsing URL parameters:', error);
		return defaultState;
	}
}
