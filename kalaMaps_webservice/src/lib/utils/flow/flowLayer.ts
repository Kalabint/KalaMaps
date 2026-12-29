/**
 * The Flow view of the Traffic map: loads the flow tiles of what the map shows, has the
 * worker walk them into streams, hands out their deck layer configs and runs the clock
 * that moves them. trafficLayer.ts mounts it while Flow is chosen. Where the reader asks
 * for reduced motion, the streams stand as strokes and no frame is asked for.
 *
 * Each build gets layer ids of its own, so DeckGLOverlay fades it in over the one before,
 * which stays on the map while it moves and until the new one is there.
 */
import type maplibregl from 'maplibre-gl';
import { loadTile } from '$lib/utils/tileCache';
import { FlowTripsLayer, type FlowClock } from './flowTripsLayer';
import type { FlowCell, PackedTier } from './streams';
import type { FlowJob } from './flow.worker';

/** Below this map zoom there is no flow: a view holds more cells than it could show. */
export const FLOW_MIN_ZOOM = 10;
/** From this map zoom the res-12 cells are read, below it res 10. */
export const FLOW_FINE_ZOOM = 13;

/** The flow tiles' zoom for a map zoom. */
export function flowTileZoom(zoom: number): number {
	return zoom >= FLOW_FINE_ZOOM ? 13 : Math.min(12, Math.floor(zoom));
}

export interface Box {
	west: number;
	south: number;
	east: number;
	north: number;
}

export function flowTileUrls(box: Box, z: number, hour: number | null): string[] {
	const n = 2 ** z;
	const tx = (lon: number) => Math.min(n - 1, Math.max(0, Math.floor(((lon + 180) / 360) * n)));
	const ty = (lat: number) => {
		const r = (Math.max(-85, Math.min(85, lat)) * Math.PI) / 180;
		return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n);
	};
	const query = hour === null ? '' : `?hour=${hour}`;
	const [x0, x1] = [tx(box.west), tx(box.east)];
	const [y0, y1] = [ty(box.north), ty(box.south)];
	const tiles: { url: string; off: number }[] = [];
	for (let x = x0; x <= x1; x++)
		for (let y = y0; y <= y1; y++)
			tiles.push({
				url: `/api/h3-flow/${z}/${x}/${y}${query}`,
				off: (x - (x0 + x1) / 2) ** 2 + (y - (y0 + y1) / 2) ** 2
			});
	// The middle of the view first, and what is beyond the cap is its rim.
	return tiles
		.sort((a, b) => a.off - b.off)
		.slice(0, MAX_TILES)
		.map((t) => t.url);
}

export type FlowStatus = 'zoom' | 'loading' | 'ready' | 'empty' | 'failed';

export interface FlowState {
	status: FlowStatus;
	/** The streams are of all hours although an hour is chosen: the zoomed-out cells have none. */
	allHours: boolean;
}

export type FlowMap = Pick<
	maplibregl.Map,
	'on' | 'off' | 'getBounds' | 'getZoom' | 'triggerRepaint'
>;

export interface Flow {
	/** The hour the streams are of; null for all hours. */
	setHour(hour: number | null): void;
	destroy(): void;
}

/** The view is built this much wider on each side, so a small pan needs no new build. */
const MARGIN = 0.25;
/** A zoom further than this from the build's re-times and re-walks it. */
const REZOOM = 0.6;
/** Most tiles of one build: a tilted view's bounds reach the horizon. */
const MAX_TILES = 48;

interface Built {
	box: Box;
	zoom: number;
	hour: number | null;
}

export function mountFlow(
	map: FlowMap,
	onlayers: (configs: unknown[]) => void,
	onstate: (s: FlowState) => void,
	makeWorker: () => Worker = () =>
		new Worker(new URL('./flow.worker.ts', import.meta.url), { type: 'module' })
): Flow {
	const phone = window.matchMedia('(max-width: 1023px)').matches;
	const caps = phone
		? { maxStreams: 2500, maxPoints: 40_000 }
		: { maxStreams: 7000, maxPoints: 120_000 };
	const frameMs = phone ? 1000 / 30 : 1000 / 60;
	const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');

	let gone = false;
	let hour: number | null = null;
	/** What the newest build is of; null while there is none to keep. */
	let target: Built | null = null;
	let started = false;
	/** The newest build asked for; answers of older ones are dropped. */
	let generation = 0;
	let abort: AbortController | null = null;
	let moveTimer: ReturnType<typeof setTimeout> | null = null;
	let worker: Worker | null = null;
	const state: FlowState = { status: 'loading', allHours: false };

	// ── The clock ───────────────────────────────────────────────────────────
	let elapsed = 0;
	let last: number | null = null;
	let frame: number | null = null;
	const clock: FlowClock = { seconds: () => elapsed, still: () => reduced.matches };
	const running = () => !gone && !reduced.matches && !document.hidden && state.status === 'ready';
	function tick(now: number): void {
		frame = null;
		if (!running()) return;
		// 2 ms of slack: a display's frames do not land exactly on the interval.
		if (last === null || now - last >= frameMs - 2) {
			if (last !== null) elapsed += Math.min(now - last, 100) / 1000;
			last = now;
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
	}
	const onVisibility = () => run();
	document.addEventListener('visibilitychange', onVisibility);
	// The particles' tails change with it, also while none move.
	const onMotion = () => {
		run();
		map.triggerRepaint();
	};
	reduced.addEventListener('change', onMotion);

	function setState(status: FlowStatus): void {
		state.status = status;
		state.allHours = hour !== null && map.getZoom() < FLOW_FINE_ZOOM;
		onstate({ ...state });
		run();
	}

	// ── Building ────────────────────────────────────────────────────────────
	function layers(tiers: PackedTier[], id: number): unknown[] {
		const data = tiers.map((t) => ({
			length: t.length,
			startIndices: t.startIndices,
			attributes: {
				getPath: { value: t.positions, size: 2 },
				getColor: { value: t.colors, size: 4 },
				getTimestamps: { value: t.times, size: 1 }
			}
		}));
		const line = {
			pickable: false,
			autoHighlight: false,
			positionFormat: 'XY',
			_pathType: 'open',
			widthUnits: 'pixels',
			getWidth: 1,
			capRounded: true,
			jointRounded: true
		};
		const run = (name: string, widen: number, opacity: number) =>
			tiers.map((t, i) => ({
				...line,
				id: `flow-${id}-${name}-${i}`,
				type: 'TripsLayer',
				layerClass: FlowTripsLayer,
				data: data[i],
				widthScale: t.width * widen,
				opacity: t.opacity * opacity,
				periodS: t.periodS,
				clock
			}));
		return [
			// The roads under the particles, faint: the network and its speeds read at once.
			...tiers.map((t, i) => ({
				...line,
				id: `flow-${id}-bed-${i}`,
				type: 'PathLayer',
				data: data[i],
				widthScale: t.width,
				opacity: t.opacity * 0.28
			})),
			// A wide faint copy under each particle: its glow.
			...run('glow', 3, 0.2),
			...run('run', 1, 1)
		].filter((c) => c.data.length > 0);
	}

	function viewBox(): Box {
		const b = map.getBounds();
		const dx = (b.getEast() - b.getWest()) * MARGIN;
		const dy = (b.getNorth() - b.getSouth()) * MARGIN;
		return {
			west: b.getWest() - dx,
			east: b.getEast() + dx,
			south: b.getSouth() - dy,
			north: b.getNorth() + dy
		};
	}

	/** Whether the newest build, drawn or under way, still serves the view. */
	function serves(zoom: number): boolean {
		const built = target;
		if (!built || built.hour !== hour) return false;
		if (Math.abs(zoom - built.zoom) > REZOOM) return false;
		if (flowTileZoom(zoom) !== flowTileZoom(built.zoom)) return false;
		const b = map.getBounds();
		return (
			b.getWest() >= built.box.west &&
			b.getEast() <= built.box.east &&
			b.getSouth() >= built.box.south &&
			b.getNorth() <= built.box.north
		);
	}

	function walk(job: Omit<FlowJob, 'id'>, id: number): Promise<PackedTier[]> {
		// A walk under way is for a view nobody looks at: end it with its worker.
		worker?.terminate();
		worker = makeWorker();
		const w = worker;
		return new Promise((resolve, reject) => {
			w.onmessage = (e: MessageEvent<{ id: number; tiers: PackedTier[] }>) => resolve(e.data.tiers);
			w.onerror = (e) => reject(e);
			w.postMessage({ id, ...job });
		});
	}

	async function build(): Promise<void> {
		if (gone) return;
		started = true;
		const zoom = map.getZoom();
		if (zoom < FLOW_MIN_ZOOM) {
			generation++;
			abort?.abort();
			target = null;
			onlayers([]);
			return setState('zoom');
		}
		if (serves(zoom)) return;
		const id = ++generation;
		abort?.abort();
		const ctrl = (abort = new AbortController());
		const box = viewBox();
		const z = flowTileZoom(zoom);
		const asked = hour;
		// Streams on the map keep moving while the next ones are made.
		if (!target || state.status !== 'ready') setState('loading');
		target = { box, zoom, hour: asked };
		const tiles = await Promise.all(
			flowTileUrls(box, z, zoom >= FLOW_FINE_ZOOM ? asked : null).map((url) =>
				loadTile(url, ctrl.signal, true)
			)
		);
		if (gone || id !== generation) return;
		const cells = (tiles.flatMap((t) => t ?? []) as FlowCell[]).filter(
			([lon, lat]) => lon >= box.west && lon <= box.east && lat >= box.south && lat <= box.north
		);
		const lat = (box.south + box.north) / 2;
		const mPerPx = (40_075_016 * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** zoom);
		const spacingM = z >= 13 ? 18 : 125;
		let tiers: PackedTier[];
		try {
			tiers = await walk(
				{ cells, mPerPx, walk: { spacingM, laneOffsetM: 2.2 * mPerPx, ...caps } },
				id
			);
		} catch {
			if (gone || id !== generation) return;
			target = null;
			return setState('failed');
		}
		if (gone || id !== generation) return;
		const next = layers(tiers, id);
		// Nothing here: the next move asks again.
		if (!next.length) target = null;
		onlayers(next);
		setState(next.length ? 'ready' : 'empty');
	}

	// Not restarted by each call: a follow camera ends a move every frame.
	const onMoveEnd = () => {
		moveTimer ??= setTimeout(() => {
			moveTimer = null;
			void build();
		}, 150);
	};
	map.on('moveend', onMoveEnd);
	// After the caller has set the hour.
	queueMicrotask(() => void build());

	return {
		setHour(next) {
			if (next === hour) return;
			hour = next;
			// A slider drag asks for every hour it passes.
			if (started) onMoveEnd();
		},
		destroy() {
			gone = true;
			generation++;
			abort?.abort();
			worker?.terminate();
			if (moveTimer) clearTimeout(moveTimer);
			map.off('moveend', onMoveEnd);
			document.removeEventListener('visibilitychange', onVisibility);
			reduced.removeEventListener('change', onMotion);
			run();
		}
	};
}
