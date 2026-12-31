import { readable } from 'svelte/store';
import { browser } from '$app/environment';

/** The phone layout. A range, so that a fractional width (1023.2 px at 125 % scaling) is on one
 *  side of the desktop's `min-width: 1024px`. */
export const PHONE_QUERY = '(width < 1024px)';

export const isMobile = readable(false, (set) => {
	if (!browser) return;

	const mediaQuery = window.matchMedia(PHONE_QUERY);

	function update(e: MediaQueryListEvent) {
		set(e.matches);
	}

	set(mediaQuery.matches);

	mediaQuery.addEventListener('change', update);

	return () => mediaQuery.removeEventListener('change', update);
});

import { derived, writable } from 'svelte/store';

/**
 * A store to control the visibility of the sidebar on mobile devices.
 */
export const isMobileSidebarOpen = writable(false);

/** "Open the settings page list" request counter: the bottom bar's Settings item while on /settings. */
export const settingsMenuRequest = writable(0);

/**
 * A store to control whether OSRM routing mode is active.
 */
export const routingMode = writable(false);

/**
 * Whether point-route mode is active: a click on a track point resolves the one
 * trip that point belongs to. Mutually exclusive with routingMode — both consume
 * the same map click.
 */
export const pointRouteMode = writable(false);

/**
 * Whether Travel-time is on: a click on the empty map sets the origin of a
 * reachability flood. Held by its tool (travelTimeLayer.ts) while it is mounted.
 */
export const travelTimeMode = writable(false);

/**
 * Whether Passes is on: a click on the empty map sets the spot whose passes are
 * listed. Held by its tool (passes.svelte.ts) while it is mounted.
 */
export const passesMode = writable(false);

/** The modes that take the empty-map click; at most one is on. */
const MAP_MODES = {
	routing: routingMode,
	pointRoute: pointRouteMode,
	travelTime: travelTimeMode,
	passes: passesMode
};

export type MapMode = keyof typeof MAP_MODES;

/** Turns `mode` on and every other mode off; null turns them all off. */
export function setMapMode(mode: MapMode | null): void {
	for (const [name, store] of Object.entries(MAP_MODES)) store.set(name === mode);
}

/** The mode that holds the click now, if any. */
export const activeMapMode = derived(
	Object.values(MAP_MODES),
	(values: boolean[]): MapMode | null =>
		(Object.keys(MAP_MODES) as MapMode[])[values.indexOf(true)] ?? null
);

/** Whether the fuposta speed-statistics HUD is shown on the map. */
export const fupostaVisible = writable(true);

/**
 * Session-only override of the hideDisabledDevices preference — the device
 * panel's "Show all devices" checkbox. Deliberately not persisted: the pref is
 * the default view, this is a peek.
 */
export const showDisabledDevices = writable(false);

/** Active OSRM routing profile. */
export const routeProfile = writable<'car' | 'bike' | 'foot'>('car');

/** Whether to request alternative routes from OSRM. */
export const routeAlternatives = writable(false);

/** Which endpoint is currently being re-picked by clicking the map. */
export const editingEndpoint = writable<'start' | 'end' | null>(null);

/**
 * Whether the map click belongs to a mode, or to re-picking a route endpoint
 * (handleMapClick serves that first). While it does, overlays answer no pointer
 * events: MapWorkspace makes their deck layers unpickable.
 */
export const mapClickHeld = derived(
	[...Object.values(MAP_MODES), editingEndpoint],
	(values: unknown[]) => values.some((v) => v !== false && v !== null)
);
