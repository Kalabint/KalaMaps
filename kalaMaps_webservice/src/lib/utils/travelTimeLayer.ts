/**
 * Travel-time: a mode on the map. While it is mounted a click on the empty map
 * sets the origin of a reachability flood (/api/reachability), drawn as one
 * deck.gl H3 layer coloured by minutes, with a marker at the origin.
 *
 * Mounting takes the click through setMapMode (routing and trip-from-point go
 * off); destroying releases it if it is still held, and removes the click
 * handler and aborts the request in flight. Like mountTraffic it draws nothing
 * itself: it hands its layer configs out (onlayers) for MapWorkspace's deck
 * overlay. The cells are not pickable: the mode holds the click, so a click on
 * a cell sets the origin like a click anywhere.
 */
import type * as maplibregl from 'maplibre-gl';
import { get } from 'svelte/store';
import { turboColor } from '$lib/utils/colormap';
import { markerLayer } from '$lib/utils/mapMarker';
import { editingEndpoint, setMapMode, travelTimeMode } from '$lib/stores/ui';

export const REACH_LAYER = 'reachability';
export const REACH_ORIGIN = 'reachability-origin';

/** The debounce between a new origin or a larger budget and its request. */
const REFETCH_MS = 300;

export interface ReachabilityCell {
	h3_index: string;
	minutes: number;
}

export interface TravelTimeState {
	origin: { lat: number; lon: number } | null;
	/** The budget the cells are coloured for. */
	minutes: number;
	loading: boolean;
	error: string | null;
	/** What is drawn; elapsedMs is 0 for a budget filtered from the cached flood. */
	stats: { cellCount: number; elapsedMs: number } | null;
}

export interface TravelTime {
	/** The time budget in minutes. */
	budget(minutes: number): void;
	destroy(): void;
}

type MapEvents = Pick<maplibregl.Map, 'on' | 'off'>;

/**
 * Puts Travel-time on a map. `onlayers` gets the deck layer configs each time
 * what is drawn changes; `onstate` the origin, request and result state.
 */
export function mountTravelTime(
	m: MapEvents,
	minutes: number,
	onlayers: (configs: unknown[]) => void,
	onstate: (s: TravelTimeState) => void
): TravelTime {
	let gone = false;
	let origin: TravelTimeState['origin'] = null;
	let maxMinutes = minutes;
	let cells: ReachabilityCell[] = [];
	let loading = false;
	let error: string | null = null;
	let stats: TravelTimeState['stats'] = null;

	// A flood for N minutes CONTAINS every smaller radius (each cell carries its
	// cost), so only a LARGER radius or a new origin needs the API: smaller ones
	// filter the cached superset client-side.
	let fetched: {
		lat: number;
		lon: number;
		minutes: number;
		cells: ReachabilityCell[];
		elapsedMs: number;
	} | null = null;
	let debounceTimer: ReturnType<typeof setTimeout> | null = null;
	// Each new request aborts the one in flight: its answer is for a stale point
	// or budget, and the flood is expensive, so cancel rather than let clicks pile
	// onto the (serial) fuposta service. The abort propagates through the proxy to
	// the upstream, so the queue actually drains.
	let inflight: AbortController | null = null;

	function emit(): void {
		if (gone) return;
		onlayers([
			...(cells.length
				? [
						{
							id: REACH_LAYER,
							type: 'H3HexagonLayer',
							visible: true,
							pickable: false,
							props: {
								data: cells,
								getHexagon: (d: ReachabilityCell) => d.h3_index,
								getFillColor: (d: ReachabilityCell) => turboColor(d.minutes / maxMinutes),
								extruded: false,
								coverage: 0.85,
								opacity: 0.75
							},
							updateTriggers: { getFillColor: [maxMinutes] }
						}
					]
				: []),
			...(origin ? [markerLayer(REACH_ORIGIN, [origin.lon, origin.lat], 'origin')] : [])
		]);
		onstate({ origin, minutes: maxMinutes, loading, error, stats });
	}

	function applyFromCache(): boolean {
		if (!origin || !fetched) return false;
		if (fetched.lat !== origin.lat || fetched.lon !== origin.lon) return false;
		if (maxMinutes > fetched.minutes) return false;
		cells =
			maxMinutes === fetched.minutes
				? fetched.cells
				: fetched.cells.filter((c) => c.minutes <= maxMinutes);
		stats = {
			cellCount: cells.length,
			elapsedMs: maxMinutes === fetched.minutes ? fetched.elapsedMs : 0
		};
		return true;
	}

	function scheduleRefetch(): void {
		if (!origin) return;
		if (debounceTimer) clearTimeout(debounceTimer);
		debounceTimer = null;
		if (applyFromCache()) return emit();
		debounceTimer = setTimeout(doFetch, REFETCH_MS);
		emit();
	}

	async function doFetch(): Promise<void> {
		debounceTimer = null;
		if (gone || !origin) return;
		const target = { lat: origin.lat, lon: origin.lon, minutes: maxMinutes };
		inflight?.abort();
		const ctrl = new AbortController();
		inflight = ctrl;
		loading = true;
		error = null;
		emit();
		try {
			const res = await fetch(
				`/api/reachability?lat=${target.lat}&lon=${target.lon}&minutes=${target.minutes}`,
				{ signal: ctrl.signal }
			);
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error(err.error ?? `HTTP ${res.status}`);
			}
			const payload = await res.json();
			if (ctrl.signal.aborted) return;
			fetched = { ...target, cells: payload.cells ?? [], elapsedMs: payload.elapsed_ms };
			// Params may have moved while in flight; a cache miss asks again.
			if (!applyFromCache()) scheduleRefetch();
		} catch (e) {
			if (ctrl.signal.aborted) return; // superseded: the newer request owns the state
			error = e instanceof Error ? e.message : String(e);
			cells = [];
			stats = null;
		} finally {
			// Only the current request clears the spinner; a superseded one leaves
			// loading on for its successor, so the state never flickers to idle.
			if (inflight === ctrl) {
				inflight = null;
				loading = false;
			}
			emit();
		}
	}

	const onClick = (e: maplibregl.MapMouseEvent) => {
		// Re-picking a route endpoint takes the click first (handleMapClick).
		if (gone || !get(travelTimeMode) || get(editingEndpoint) !== null) return;
		origin = { lat: e.lngLat.lat, lon: e.lngLat.lng };
		scheduleRefetch();
	};
	m.on('click', onClick);
	setMapMode('travelTime');
	emit();

	return {
		budget(next) {
			if (next === maxMinutes) return;
			maxMinutes = next;
			scheduleRefetch();
			if (!origin) emit();
		},
		destroy() {
			gone = true;
			m.off('click', onClick);
			if (debounceTimer) clearTimeout(debounceTimer);
			inflight?.abort();
			// Still ours: another mode taking the click has already cleared the flag.
			if (get(travelTimeMode)) setMapMode(null);
		}
	};
}
