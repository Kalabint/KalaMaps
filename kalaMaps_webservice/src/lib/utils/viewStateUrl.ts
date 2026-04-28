import { browser } from '$app/environment';
import type { ViewState } from '$lib/stores/viewState';

// Configuration for URL updates
const CONFIG = {
	// Define which parameters should be included in URL
	urlParams: ['longitude', 'latitude', 'zoom', 'pitch', 'bearing'],
	// Minimum change thresholds before updating URL
	thresholds: {
		longitude: 0.0001,
		latitude: 0.0001,
		zoom: 0.01,
		pitch: 1,
		bearing: 1
	},
	// Debounce delay in milliseconds (updated to 5s max as requested)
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
    const params = new URLSearchParams();
    CONFIG.urlParams.forEach((param) => {
        const value = viewState[param];
        if (typeof value === 'number') {
            params.set(param, value.toString());
        }
    });
    window.history.replaceState(null, '', `${window.location.pathname}?${params.toString()}`);
    lastViewState = { ...viewState };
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
        // Only update if there's significant change
        if (!lastViewState || hasSignificantChange(viewState, lastViewState)) {
            const params = new URLSearchParams();
            
            CONFIG.urlParams.forEach(param => {
                const value = viewState[param];
                if (typeof value === 'number') {
                    params.set(param, value.toString());
                }
            });

			window.history.replaceState(null, '', `${window.location.pathname}?${params.toString()}`);

			lastViewState = { ...viewState };
		}
	}, CONFIG.debounceDelay);
}

export function getInitialViewState(defaultState: ViewState): ViewState {
	if (!browser) return defaultState;

	try {
		const params = new URLSearchParams(window.location.search);
		const urlState: Partial<ViewState> = {};

		CONFIG.urlParams.forEach((param) => {
			const value = params.get(param);
			if (value !== null) {
				const numValue = parseFloat(value);
				if (!isNaN(numValue)) {
					urlState[param] = numValue;
				}
			}
		});

		// If URL has longitude=0 AND latitude=0, the position was never set to a real
		// location — discard it so the server-side Traccar defaults take effect.
		if (urlState.longitude === 0 && urlState.latitude === 0) {
			delete urlState.longitude;
			delete urlState.latitude;
			delete urlState.zoom;
		}

		return { ...defaultState, ...urlState };
	} catch (error) {
		console.warn('Error parsing URL parameters:', error);
		return defaultState;
	}
}
