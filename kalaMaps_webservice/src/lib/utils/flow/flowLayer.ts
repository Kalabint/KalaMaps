/**
 * The Flow view of the Traffic map: loads the flow tiles of what the map shows, lets the
 * particles of swarm.ts loose in them and runs the clock; strokes.ts draws their steps.
 * trafficLayer.ts mounts it while Flow is chosen. Where the reader asks for reduced motion,
 * one moment of it stands and no frame is asked for.
 */
import type maplibregl from 'maplibre-gl';
import { loadTile } from '$lib/utils/tileCache';
import { Field, LIFE_S, type FlowCell, type Particle } from './swarm';
import { mountStrokes, TRAIL_S, type Strokes, type StrokesMap } from './strokes';
import { flowColor } from './colour';

/** Below this map zoom there is no flow: a view holds more cells than it could show. */
export const FLOW_MIN_ZOOM = 10;
/** From this map zoom the res-12 cells are read, below it res 10. */
export const FLOW_FINE_ZOOM = 12;

/** The flow tiles' zoom for a map zoom. */
export function flowTileZoom(zoom: number): number {
	return Math.min(13, Math.floor(zoom));
}

export interface Box {
	west: number;
	south: number;
	east: number;
	north: number;
}

/**
 * Part of every flow tile URL. Raise it whenever the shape of a mode changes: browsers keep
 * the tiles for an hour, and cells of another shape walk as no traffic at all.
 */
const TILE_VERSION = 2;

export function flowTileUrls(box: Box, z: number, hour: number | null): string[] {
	const n = 2 ** z;
	const tx = (lon: number) => Math.min(n - 1, Math.max(0, Math.floor(((lon + 180) / 360) * n)));
	const ty = (lat: number) => {
		const r = (Math.max(-85, Math.min(85, lat)) * Math.PI) / 180;
		return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n);
	};
	const query = `?v=${TILE_VERSION}${hour === null ? '' : `&hour=${hour}`}`;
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
	/** The flow is of all hours although an hour is chosen: the zoomed-out cells have none. */
	allHours: boolean;
}

export type FlowMap = StrokesMap &
	Pick<maplibregl.Map, 'on' | 'off' | 'getBounds' | 'getCenter' | 'getZoom'>;

export interface Flow {
	/** The hour the flow is of; null for all hours. */
	setHour(hour: number | null): void;
	destroy(): void;
}

/** The view is built this much wider on each side, so a small pan needs no new build. */
const MARGIN = 0.25;
/** A zoom further than this from the build's loads and times it anew. */
const REZOOM = 0.6;
/** Most tiles of one build: a tilted view's bounds reach the horizon. */
const MAX_TILES = 48;

interface Built {
	box: Box;
	zoom: number;
	hour: number | null;
}

export function mountFlow(map: FlowMap, onstate: (s: FlowState) => void): Flow {
	const phone = window.matchMedia('(max-width: 1023px)').matches;
	const most = phone ? 220 : 500;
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
	const state: FlowState = { status: 'loading', allHours: false };
	// ── The particles ───────────────────────────────────────────────────────
	const mercator = (lon: number, lat: number): [number, number] => [
		(lon + 180) / 360,
		0.5 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / (2 * Math.PI)
	];
	const c0 = map.getCenter();
	const origin = mercator(c0.lng, c0.lat);
	let strokes: Strokes | null = null;
	/** This map cannot draw the strokes. */
	let broken = false;
	let field: Field | null = null;
	/** `free`: when its step ends, on the clock. */
	let swarm: { p: Particle; free: number }[] = [];
	let rate = 60;
	let elapsed = 0;
	let last: number | null = null;
	let frame: number | null = null;

	function walk(until: number): void {
		if (!field || !strokes) return;
		for (const one of swarm) {
			// No more than a dozen steps a picture, however far behind.
			for (let guard = 0; one.free <= until && guard < 12; guard++) {
				const [ax, ay] = mercator(...field.lonLat(one.p.x, one.p.y));
				const s = field.advance(one.p);
				if (s === null) {
					const fresh = field.start();
					if (!fresh) return;
					one.p = fresh;
					one.free = Math.max(one.free, until);
					break;
				}
				const [bx, by] = mercator(...field.lonLat(one.p.x, one.p.y));
				const takes = s / rate;
				strokes.add(
					ax - origin[0],
					ay - origin[1],
					bx - origin[0],
					by - origin[1],
					one.free,
					takes,
					flowColor(one.p.kmh)
				);
				one.free += takes;
			}
		}
	}
	const running = () => !gone && !reduced.matches && !document.hidden && state.status === 'ready';
	function tick(now: number): void {
		frame = null;
		if (!running()) return;
		// 2 ms of slack: a display's frames do not land exactly on the interval.
		if (last === null || now - last >= frameMs - 2) {
			if (last !== null) elapsed += Math.min(now - last, 100) / 1000;
			last = now;
			walk(elapsed);
			strokes?.at(elapsed);
			map.triggerRepaint();
		}
		frame = requestAnimationFrame(tick);
	}
	/** Standing still for reduced motion: what a moment of it looks like. */
	function hold(): void {
		for (let i = 0; i < 30; i++) walk((elapsed += TRAIL_S / 30));
		strokes?.at(elapsed);
		map.triggerRepaint();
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
	const onMotion = () => {
		run();
		if (reduced.matches) hold();
	};
	reduced.addEventListener('change', onMotion);

	function setState(status: FlowStatus): void {
		state.status = status;
		state.allHours = hour !== null && map.getZoom() < FLOW_FINE_ZOOM;
		onstate({ ...state });
		run();
	}

	/**
	 * The particles go on in the new field; one that it does not reach starts anew on its
	 * next step, having shown nothing.
	 */
	function take(next: Field, was: Field | null): void {
		const many = Math.min(most, Math.max(30, Math.round(next.size / 110)));
		const kept = was
			? swarm.flatMap((one) => {
					const [x, y] = next.metres(...was.lonLat(one.p.x, one.p.y));
					return [{ ...one, p: { ...one.p, x, y } }];
				})
			: [];
		field = next;
		swarm = kept.slice(0, many);
		while (swarm.length < many) {
			const p = next.start();
			if (!p) break;
			// The first ones are of all ages, or they would end their lives together.
			if (!was) p.age = (Math.random() * LIFE_S) / 2;
			// Not all at once: the first ones set out over half a second.
			swarm.push({ p, free: elapsed + Math.random() * 0.5 });
		}
		// Wider than the demos' stroke, for the dark map.
		strokes ??= mountStrokes(map, 'flow-strokes', origin, { width: 2.7 }, () => {
			broken = true;
			setState('failed');
		});
	}
	/** Nothing to walk in: the particles and what they drew go. */
	function drop(): void {
		target = null;
		field = null;
		swarm = [];
		strokes?.clear();
		map.triggerRepaint();
	}

	// ── Building ────────────────────────────────────────────────────────────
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

	async function build(): Promise<void> {
		if (gone) return;
		started = true;
		const zoom = map.getZoom();
		if (zoom < FLOW_MIN_ZOOM) {
			generation++;
			abort?.abort();
			drop();
			return setState('zoom');
		}
		if (serves(zoom)) return;
		const id = ++generation;
		abort?.abort();
		const ctrl = (abort = new AbortController());
		const box = viewBox();
		const z = flowTileZoom(zoom);
		const asked = hour;
		// The particles on the map keep walking while the next field loads.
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
		// A minute of driving a second, true to scale on the ground, except where that would race or stand.
		rate = 60 * Math.min(1, mPerPx / 0.8) * Math.max(1, mPerPx / 13);
		const next = new Field(cells, [(box.west + box.east) / 2, lat], z >= FLOW_FINE_ZOOM ? 19 : 125);
		if (!next.size) {
			drop();
			return setState('empty');
		}
		take(next, field);
		setState(broken ? 'failed' : 'ready');
		if (reduced.matches) hold();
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
			strokes?.destroy();
			strokes = null;
			if (moveTimer) clearTimeout(moveTimer);
			map.off('moveend', onMoveEnd);
			document.removeEventListener('visibilitychange', onVisibility);
			reduced.removeEventListener('change', onMotion);
			run();
		}
	};
}
