/**
 * The Flow view of the Traffic map. Tiles, field and particles live in flow.worker.ts; here
 * the view's ground is told to it, the clock is run and it is asked for the steps up to a
 * little ahead of it, which strokes.ts draws. trafficLayer.ts mounts it while Flow is chosen.
 * Where the reader asks for reduced motion, one moment of it stands and no frame is asked for.
 */
import type * as maplibregl from 'maplibre-gl';
import { PHONE_QUERY } from '$lib/stores/ui';
import { mountStrokes, TRAIL_S, type Strokes, type StrokesMap } from './strokes';
import type { FlowLoad, FromWorker, ToWorker } from './engine';
import {
	FLOW_FINE_ZOOM,
	FLOW_MIN_ZOOM,
	flowTileZoom,
	groundPolygon,
	metresPerWorld,
	worldX,
	worldY,
	type GroundMap
} from './view';

export { FLOW_MIN_ZOOM };

export type FlowStatus = 'zoom' | FlowLoad;

export interface FlowState {
	status: FlowStatus;
	/** The flow is of all hours although an hour is chosen: the zoomed-out cells have none. */
	allHours: boolean;
}

export type FlowMap = StrokesMap &
	GroundMap &
	Pick<maplibregl.Map, 'on' | 'off' | 'getCenter' | 'getZoom'>;

export interface Flow {
	/** The hour the flow is of; null for all hours. */
	setHour(hour: number | null): void;
	destroy(): void;
}

/** Steps are asked for up to this far ahead of the clock, s, this often, ms. An answer can be a
 *  quarter second late while the worker builds tiles. */
const AHEAD_S = 0.5;
const ASK_MS = 100;
/** The view is looked at this long after a move ends, and this often while it moves, ms. */
const MOVED_MS = 150;
const MOVING_MS = 250;

export function mountFlow(map: FlowMap, onstate: (s: FlowState) => void): Flow {
	const phone = window.matchMedia(PHONE_QUERY).matches;
	const frameMs = phone ? 1000 / 30 : 1000 / 60;
	const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');

	let gone = false;
	/** The worker died, or this map cannot draw the strokes. */
	let broken = false;
	let hour: number | null = null;
	let started = false;
	let moveTimer: ReturnType<typeof setTimeout> | null = null;
	const state: FlowState = { status: 'loading', allHours: false };
	let told = '';
	const centre = map.getCenter();
	const origin: [number, number] = [worldX(centre.lng), worldY(centre.lat)];
	let strokes: Strokes | null = null;
	let elapsed = 0;
	/** Until when on the clock something of the strokes can be seen. */
	let drawn = 0;
	let last: number | null = null;
	let asked = -Infinity;
	let frame: number | null = null;

	const worker = new Worker(new URL('./flow.worker.ts', import.meta.url), { type: 'module' });
	const tell = (message: ToWorker) => worker.postMessage(message);
	worker.onmessage = (event: MessageEvent<FromWorker>) => hear(event.data);
	worker.onerror = (event) => {
		console.error('flow:', event.message);
		fail();
	};
	tell({ type: 'init', origin, most: phone ? 220 : 500 });

	const running = () =>
		!gone &&
		!broken &&
		!reduced.matches &&
		!document.hidden &&
		(state.status === 'ready' || elapsed < drawn);
	function tick(now: number): void {
		frame = null;
		if (!running()) return run();
		// 2 ms of slack: a display's frames do not land exactly on the interval.
		if (last === null || now - last >= frameMs - 2) {
			if (last !== null) elapsed += Math.min(now - last, 100) / 1000;
			last = now;
			if (state.status === 'ready' && now - asked >= ASK_MS) {
				asked = now;
				tell({ type: 'until', now: elapsed, until: elapsed + AHEAD_S });
			}
			strokes?.at(elapsed);
			map.triggerRepaint();
		}
		frame = requestAnimationFrame(tick);
	}
	function run(): void {
		if (running()) {
			if (frame === null) frame = requestAnimationFrame(tick);
			return;
		}
		if (frame !== null) cancelAnimationFrame(frame);
		frame = null;
		last = null;
		asked = -Infinity;
	}
	/** Standing still for reduced motion: asks for what a moment of it looks like. */
	function hold(): void {
		if (reduced.matches && state.status === 'ready')
			tell({ type: 'until', now: elapsed, until: elapsed + TRAIL_S, still: true });
	}
	const onVisibility = () => run();
	document.addEventListener('visibilitychange', onVisibility);
	const onMotion = () => {
		run();
		hold();
	};
	reduced.addEventListener('change', onMotion);

	function setState(status: FlowStatus): void {
		state.status = status;
		state.allHours = hour !== null && map.getZoom() < FLOW_FINE_ZOOM;
		const next = `${status} ${state.allHours}`;
		if (next !== told) {
			told = next;
			onstate({ ...state });
		}
		run();
	}

	/** Nothing to show: what is drawn goes. */
	function wipe(): void {
		strokes?.clear();
		drawn = 0;
		map.triggerRepaint();
	}

	function fail(): void {
		broken = true;
		worker.terminate();
		wipe();
		setState('failed');
	}

	function hear(message: FromWorker): void {
		// An answer to what was asked before the zoom left the flow's range.
		if (gone || broken || state.status === 'zoom') return;
		if (message.type === 'steps') {
			if (!strokes) return;
			if (message.still !== undefined) {
				strokes.clear();
				elapsed = message.still;
			}
			strokes.addAll(message.steps);
			drawn = elapsed + AHEAD_S + TRAIL_S;
			strokes.at(elapsed);
			map.triggerRepaint();
			return run();
		}
		if (message.status === 'ready') {
			// Wider than the demos' stroke, for the dark map.
			strokes ??= mountStrokes(map, 'flow-strokes', origin, { width: 2.7 }, fail);
			if (broken) return;
		}
		if (message.status === 'empty' || message.status === 'failed') wipe();
		setState(message.status);
		hold();
	}

	function view(): void {
		if (gone || broken) return;
		started = true;
		const zoom = map.getZoom();
		if (zoom < FLOW_MIN_ZOOM) {
			tell({ type: 'off' });
			wipe();
			return setState('zoom');
		}
		const { lng, lat } = map.getCenter();
		const mid: [number, number] = [worldX(lng), worldY(lat)];
		setState(state.status === 'zoom' ? 'loading' : state.status);
		tell({
			type: 'view',
			poly: groundPolygon(map),
			mid,
			z: flowTileZoom(zoom),
			metresPerPx: metresPerWorld(mid[1]) / (512 * 2 ** zoom),
			hour
		});
	}

	// Not restarted by each call: a follow camera ends a move every frame.
	const later = (ms: number) => {
		moveTimer ??= setTimeout(() => {
			moveTimer = null;
			view();
		}, ms);
	};
	const onMove = () => later(MOVING_MS);
	const onMoveEnd = () => later(MOVED_MS);
	map.on('move', onMove);
	map.on('moveend', onMoveEnd);
	// After the caller has set the hour.
	queueMicrotask(view);

	return {
		setHour(next) {
			if (next === hour) return;
			hour = next;
			// A slider drag asks for every hour it passes.
			if (started) onMoveEnd();
		},
		destroy() {
			gone = true;
			worker.terminate();
			strokes?.destroy();
			strokes = null;
			if (moveTimer) clearTimeout(moveTimer);
			map.off('move', onMove);
			map.off('moveend', onMoveEnd);
			document.removeEventListener('visibilitychange', onVisibility);
			reduced.removeEventListener('change', onMotion);
			run();
		}
	};
}
