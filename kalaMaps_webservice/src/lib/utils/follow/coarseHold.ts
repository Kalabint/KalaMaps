/**
 * Coarse background first, under a fast, following playback.
 *
 * On a slow line the camera leaves the map's own tiles before they arrive.
 * MapLibre draws a coarser parent only if it already holds one and asks for none
 * while the ideal tile is loading, and it has no setting for either. While held,
 * a base map source therefore
 * - keeps the HOLD_ZOOM tiles of the view and of the way ahead, so MapLibre
 *   has a parent to draw,
 * - sends its requests in turn: coarse before fine, a few at a time, and no new
 *   fine one while the view lacks a coarse one.
 * MapLibre has no public call for any of this: it wraps private methods of its TileManager.
 */
import type * as maplibregl from 'maplibre-gl';
import { playbackRate, type PlayableFix } from './playbackClock';

/** Some 90 kB for 6.7 km of ground (47 N), with the main roads, water and land cover. */
const HOLD_ZOOM = 12;
/** Wall time, not distance: a line needs the same seconds whatever the speed. */
const AHEAD_S = 5;
/** The list ends here: a few seconds of any road are far fewer, and each tile is retained. */
const MAX_AHEAD = 48;
/** A tile crossed in less than this cannot arrive and be seen. */
const SEEN_MS = 500;
/** In flight at once. Coarse tiles come in the order the camera needs them. */
const COARSE_AT_ONCE = 2;
/** Enough to keep a fast line busy, few enough for a coarse tile to get through a slow one. */
const FINE_AT_ONCE = 4;
const MIN_SPEED = 10;
/** From this map zoom on the base map draws from tiles two levels finer than HOLD_ZOOM. */
const MIN_MAP_ZOOM = HOLD_ZOOM + 2;
/** How often the way ahead is listed again. */
const RELIST_MS = 250;
/** Metres in a degree of latitude. */
const M_PER_DEG = 111_320;

interface TileID {
	key: string;
	canonical: { z: number };
	scaledTo(z: number): TileID;
}

interface Tile {
	tileID: TileID;
	state: string;
	actor?: unknown;
	hasData(): boolean;
	upload(context: unknown): void;
}

/** What of MapLibre's TileManager the wraps touch. */
export interface TileHolder {
	_inViewTiles: {
		getAllTiles(): Tile[];
		getTileById(key: string): Tile | undefined;
		isIdRenderable(id: string, symbolLayer?: boolean): boolean | undefined;
	};
	/** What the last update was given, to run one again. */
	projectedCamera: unknown;
	worldCoordinateHelper: unknown;
	terrain: unknown;
	update(camera: unknown, world: unknown, terrain?: unknown): void;
	_addTile(id: TileID): Tile;
	_updateRetainedTiles(ideal: TileID[], zoom: number): Record<string, TileID>;
	_loadTile(tile: Tile, id: string, state: string, hadData: boolean): Promise<void>;
}

const WRAPPED = ['update', '_updateRetainedTiles', '_loadTile'] as const;

export type TileXY = [x: number, y: number];

export interface Place extends PlayableFix {
	lat: number;
	lng: number;
}

/**
 * The `zoom` tiles within `radiusM` of the track from `fromTs` on, for as long as
 * playback takes `seconds`, in driving order, each once and at most MAX_AHEAD.
 * Where the camera flies over the ground, as across a long data gap, only the end
 * of the stretch counts.
 */
export function tilesAhead(
	positions: readonly Place[],
	fromTs: number,
	speedMult: number,
	skipGaps: boolean,
	zoom: number,
	radiusM: number,
	seconds = AHEAD_S
): TileXY[] {
	const n = 2 ** zoom;
	const found = new Map<number, TileXY>();
	const add = (lat: number, lng: number) => {
		const cos = Math.cos((lat * Math.PI) / 180);
		const dLat = radiusM / M_PER_DEG;
		const dLng = dLat / cos;
		const col = (at: number) => Math.floor(((at + 180) / 360) * n);
		const row = (at: number) =>
			Math.floor(((1 - Math.asinh(Math.tan((at * Math.PI) / 180)) / Math.PI) / 2) * n);
		for (let x = col(lng - dLng); x <= col(lng + dLng); x++) {
			for (let y = row(lat + dLat); y <= row(lat - dLat); y++) {
				if (found.size >= MAX_AHEAD) return;
				if (x >= 0 && x < n && y >= 0 && y < n) found.set(x * n + y, [x, y]);
			}
		}
	};

	// The segment holding fromTs.
	let lo = 0,
		hi = positions.length - 1;
	while (lo + 1 < hi) {
		const mid = (lo + hi) >> 1;
		if (positions[mid].ts <= fromTs) lo = mid;
		else hi = mid;
	}
	let left = seconds * 1000;
	for (let i = lo; i + 1 < positions.length && left > 0 && found.size < MAX_AHEAD; i++) {
		const a = positions[i],
			b = positions[i + 1];
		const span = b.ts - a.ts;
		if (span <= 0) continue;
		const rate = playbackRate(span, speedMult, skipGaps);
		const start = Math.min(1, Math.max(0, (fromTs - a.ts) / span));
		const end = Math.min(1, start + (left * rate) / span);
		const wallMs = ((end - start) * span) / rate;
		left -= wallMs;
		// Steps no longer than the radius, so no tile falls between two of them.
		const metres =
			(end - start) *
			Math.hypot(b.lat - a.lat, (b.lng - a.lng) * Math.cos((a.lat * Math.PI) / 180)) *
			M_PER_DEG;
		const tileM = (360 * M_PER_DEG * Math.cos((a.lat * Math.PI) / 180)) / n;
		if (metres * SEEN_MS > tileM * wallMs) {
			if (end === 1) add(b.lat, b.lng);
			continue;
		}
		const steps = Math.max(1, Math.ceil(metres / radiusM));
		for (let k = 0; k <= steps && found.size < MAX_AHEAD; k++) {
			const f = start + ((end - start) * k) / steps;
			add(a.lat + (b.lat - a.lat) * f, a.lng + (b.lng - a.lng) * f);
		}
	}
	return [...found.values()];
}

/** Returns the undo, or null where this MapLibre has no such methods. */
export function holdCoarse(
	cache: TileHolder | undefined,
	zoom: number,
	ahead: () => readonly TileXY[]
): (() => void) | null {
	const tiles = cache?._inViewTiles;
	if (
		!cache ||
		!tiles ||
		typeof tiles.isIdRenderable !== 'function' ||
		[...WRAPPED, '_addTile' as const].some((m) => typeof cache[m] !== 'function')
	) {
		return null;
	}
	const { update, _updateRetainedTiles: retainTiles, _loadTile: load } = cache;
	const { isIdRenderable } = tiles;
	/** Sends a tile's request. */
	const waiting = new Map<Tile, () => void>();
	/** Keys of the coarse tiles wanted, the most urgent first. */
	let order: string[] = [];
	/** Those of them the view itself needs. */
	let inView = new Set<string>();
	/** Those kept ready but not drawn. */
	const hidden = new Set<string>();
	const fine = (tile: Tile) => tile.tileID.canonical.z > zoom;
	const deferred = new WeakSet<Tile>();
	// Symbols must be placed before their first upload, or their buffers stay empty and the
	// next placement throws. A tile that is not drawn is not placed, so it must not upload.
	const uploadWhenDrawn = (tile: Tile) => {
		if (deferred.has(tile)) return;
		deferred.add(tile);
		const upload = tile.upload;
		tile.upload = (context) => {
			if (!hidden.has(tile.tileID.key)) upload.call(tile, context);
		};
	};

	const send = (tile: Tile) => {
		const start = waiting.get(tile)!;
		waiting.delete(tile);
		start();
	};
	const pump = () => {
		const held = tiles.getAllTiles();
		for (const tile of waiting.keys()) if (!held.includes(tile)) waiting.delete(tile);
		const flying = held.filter((t) => t.state === 'loading' && !waiting.has(t));
		let coarseFlying = flying.filter((t) => !fine(t)).length;
		const rank = (tile: Tile) => order.indexOf(tile.tileID.key);
		const coarse = [...waiting.keys()].filter((t) => !fine(t)).sort((a, b) => rank(a) - rank(b));
		for (const tile of coarse) {
			if (coarseFlying >= COARSE_AT_ONCE) break;
			coarseFlying++;
			send(tile);
		}
		// Only the view's own: waiting for the way ahead too would cost most of the detail on a
		// slow line. Queued ones are 'loading' as well, so none slips past.
		if (held.some((t) => t.state === 'loading' && inView.has(t.tileID.key))) return;
		let fineFlying = flying.filter(fine).length;
		// In MapLibre's order, the middle of the view first.
		for (const tile of [...waiting.keys()]) {
			if (fineFlying >= FINE_AT_ONCE) break;
			fineFlying++;
			send(tile);
		}
	};

	cache._loadTile = function (this: TileHolder, tile, ...rest) {
		const now = () => load.call(this, tile, ...rest).finally(pump);
		// A tile MapLibre reloads has been asked for before: not ours to delay.
		if (tile.state !== 'loading' || tile.actor) return now();
		return new Promise<void>((resolve, reject) => {
			waiting.set(tile, () => void now().then(resolve, reject));
		});
	};
	cache._updateRetainedTiles = function (this: TileHolder, ideal, coveringZoom) {
		const retain = retainTiles.call(this, ideal, coveringZoom);
		hidden.clear();
		if (!ideal.length) return retain;
		const view = ideal.filter((id) => id.canonical.z > zoom);
		const missing = new Set(
			view.filter((id) => !tiles.getTileById(id.key)?.hasData()).map((id) => id.scaledTo(zoom).key)
		);
		const TileIDClass = ideal[0].constructor as new (...args: number[]) => TileID;
		const wanted = [
			...view.map((id) => id.scaledTo(zoom)),
			...ahead().map(([x, y]) => new TileIDClass(zoom, 0, zoom, x, y))
		];
		order = wanted.map((id) => id.key);
		inView = new Set(order.slice(0, view.length));
		for (const id of wanted) {
			if (retain[id.key]) continue;
			// Kept ready but not drawn, unless a fine tile of the view over it is missing.
			if (!missing.has(id.key)) hidden.add(id.key);
			uploadWhenDrawn(this._addTile(id));
			retain[id.key] = id;
		}
		return retain;
	};
	cache.update = function (this: TileHolder, ...args) {
		update.apply(this, args);
		pump();
	};
	tiles.isIdRenderable = function (id, symbolLayer) {
		return !hidden.has(id) && isIdRenderable.call(this, id, symbolLayer);
	};
	// The wraps are own properties over the prototypes' methods.
	return () => {
		for (const method of WRAPPED) delete (cache as Partial<TileHolder>)[method];
		delete (tiles as Partial<TileHolder['_inViewTiles']>).isIdRenderable;
		hidden.clear();
		const held = tiles.getAllTiles();
		for (const tile of [...waiting.keys()]) if (held.includes(tile)) send(tile);
		waiting.clear();
	};
}

/** One more MapLibre update of the source, with the camera of the last one. */
function again(cache: TileHolder): void {
	cache.update(cache.projectedCamera, cache.worldCoordinateHelper, cache.terrain);
}

/** The vector sources that are the base map: tiles from another host, not our API. */
function baseSources(map: maplibregl.Map): { id: string; maxzoom: number }[] {
	const found: { id: string; maxzoom: number }[] = [];
	for (const [id, spec] of Object.entries(map.getStyle()?.sources ?? {})) {
		if (spec.type !== 'vector') continue;
		// The loaded source holds what its TileJSON said.
		const source = map.getSource(id) as unknown as { tiles?: string[]; maxzoom?: number };
		const url = source?.tiles?.[0];
		if (!url || !/^https?:\/\//.test(url) || url.includes('/api/')) continue;
		if (new URL(url).host === location.host) continue;
		found.push({ id, maxzoom: source.maxzoom ?? 22 });
	}
	return found;
}

/** What the hold reads of the playback clock. */
export interface Playhead {
	playheadTs: number;
	speedMult: number;
	skipGaps: boolean;
}

interface Held {
	cache: TileHolder;
	zoom: number;
	ahead: TileXY[];
	release: () => void;
}

/** One per map: `frame` on every playback frame, `stop` where playback ends. */
export class CoarseHold {
	private held: Held[] | null = null;
	private listedAt = 0;

	constructor(private readonly map: maplibregl.Map) {}

	frame(following: boolean, clock: Playhead, track: readonly Place[]): void {
		if (!following || clock.speedMult < MIN_SPEED || this.map.getZoom() < MIN_MAP_ZOOM) {
			this.stop();
			return;
		}
		const fresh = !this.held;
		this.held ??= this.hold();
		const now = performance.now();
		if (!this.held.length || (!fresh && now - this.listedAt < RELIST_MS)) return;
		this.listedAt = now;
		// The whole diagonal at the centre's scale: a pitched view reaches past half of it.
		const { clientWidth, clientHeight } = this.map.getContainer();
		const perPx =
			(78_271.5 * Math.cos((this.map.getCenter().lat * Math.PI) / 180)) / 2 ** this.map.getZoom();
		const radiusM = Math.hypot(clientWidth, clientHeight) * perPx;
		for (const held of this.held) {
			const ahead = tilesAhead(
				track,
				clock.playheadTs,
				clock.speedMult,
				clock.skipGaps,
				held.zoom,
				radiusM
			);
			const changed = String(ahead) !== String(held.ahead);
			held.ahead = ahead;
			// A standing camera would not ask by itself, and the track goes on.
			if (changed) again(held.cache);
		}
	}

	stop(): void {
		if (!this.held) return;
		// A removed map has no style, and nothing left to ask for.
		const alive = !!(this.map as unknown as { style?: unknown }).style;
		for (const { cache, release } of this.held) {
			if (!alive) continue;
			release();
			// Drops what only the hold kept; a standing camera would not.
			again(cache);
		}
		if (alive) this.map.triggerRepaint();
		this.held = null;
	}

	private hold(): Held[] {
		// Private: a MapLibre that keeps its caches elsewhere gets no hold, and no error, which
		// would stop the playback clock this runs in.
		const { style } = this.map as unknown as {
			style?: { tileManagers?: Record<string, TileHolder> };
		};
		const caches = style?.tileManagers;
		if (!caches) return [];
		const held: Held[] = [];
		for (const { id, maxzoom } of baseSources(this.map)) {
			const entry = {
				cache: caches[id],
				zoom: Math.min(HOLD_ZOOM, maxzoom),
				ahead: [] as TileXY[]
			};
			const release = holdCoarse(entry.cache, entry.zoom, () => entry.ahead);
			if (release) held.push(Object.assign(entry, { release }));
		}
		return held;
	}
}
