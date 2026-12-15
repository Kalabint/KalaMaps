/**
 * Which data layer on the map is loading, and the state of the indicator that
 * draws it. Whoever owns a layer's loading state reports it here by name (the
 * /map page for its overlays, MapWorkspace for the shared trip) and
 * MapLoadingChip is the one thing that draws them. Nothing here polls: a layer
 * speaks when its own state changes, and the gate (loadGate.ts) decides when
 * that is worth drawing.
 */
import { writable, type Readable } from 'svelte/store';
import { IDLE_LOAD, stepLoad, type LoadGate } from '$lib/utils/loadGate';

/** What the map draws: whether the indicator is up, and the layers it names. */
export type MapLoading = { visible: boolean; names: string[] };

const shown = writable<MapLoading>({ visible: false, names: [] });
export const mapLoading: Readable<MapLoading> = { subscribe: shown.subscribe };

/** The layers loading now, in the order they started. */
let loading: string[] = [];
/** What the indicator names while it is up: what is loading, or what was when the last of it ended. */
let names: string[] = [];
let gate: LoadGate = IDLE_LOAD;
let timer: ReturnType<typeof setTimeout> | null = null;

/** Reports one layer's loading state. `name` is what the indicator shows it by. */
export function setLayerLoading(name: string, on: boolean): void {
	// A layer's state is often reported unchanged (the heatmap does it per block).
	if (loading.includes(name) === on) return;
	loading = on ? [...loading, name] : loading.filter((n) => n !== name);
	settle();
}

function settle(): void {
	const now = Date.now();
	const step = stepLoad(gate, loading.length > 0, now);
	gate = step.gate;
	// The hold after a load ends keeps the indicator up, so it keeps naming what
	// it was loading rather than drawing an empty name.
	if (step.visible) {
		if (loading.length) names = loading;
	} else {
		names = [];
	}
	shown.set({ visible: step.visible, names });
	if (timer !== null) clearTimeout(timer);
	// Waiting on the gate's own clock: nothing else is going to change the answer.
	timer = step.retryAt === null ? null : setTimeout(settle, Math.max(0, step.retryAt - now));
}
