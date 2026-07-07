import { browser } from '$app/environment';
import { get } from 'svelte/store';
import { viewStateStore, type ViewState } from '$lib/stores/viewState';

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
		if (!lastViewState || hasSignificantChange(viewState, lastViewState)) {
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

// ── Page loader utility ──────────────────────────────────────────────────────

export interface ViewStateParams {
	initialViewState: {
		longitude: number;
		latitude: number;
		zoom: number;
		pitch: number;
		bearing: number;
	};
	timeRange: { start: string | null; end: string | null };
	deviceIds: string[];
	view: string;
	lon: number;
	lat: number;
	zoom: number;
	pitch: number;
	bearing: number;
}

export function parseViewStateParams(url: URL): ViewStateParams {
	const lon = parseFloat(url.searchParams.get('lon') ?? '0');
	const lat = parseFloat(url.searchParams.get('lat') ?? '0');
	const zoom = parseFloat(url.searchParams.get('zoom') ?? '10');
	const pitch = parseFloat(url.searchParams.get('pitch') ?? '0');
	const bearing = parseFloat(url.searchParams.get('bearing') ?? '0');
	const t_start = url.searchParams.get('t_start');
	const t_end = url.searchParams.get('t_end');
	const device_ids = url.searchParams.get('device_ids')?.split(',') ?? [];
	const view = url.searchParams.get('view') ?? 'default';

	return {
		initialViewState: { longitude: lon, latitude: lat, zoom, pitch, bearing },
		timeRange: { start: t_start, end: t_end },
		deviceIds: device_ids,
		view,
		lon,
		lat,
		zoom,
		pitch,
		bearing
	};
}
