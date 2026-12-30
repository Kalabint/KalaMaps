/**
 * The Heatmap overlay: a track heatmap over the map's devices and range, drawn
 * as a raster tile layer. /api/heat filters and rasterizes a 512 px block of the
 * global pixel grid (heatGrid.ts) into line counts; a custom tile protocol builds
 * each map tile from its block and the 8 around it (blur, colour: in the
 * heatPaint worker). Normalisation: a log scale per tile up to the top count of
 * the 5 x 5 blocks around it, blended between the four nearest tile centres. The
 * map engine covers pan, tilt and zoom as it does for the basemap.
 */
import * as maplibregl from 'maplibre-gl';
import { readSavedTuning, writeSavedTuning } from '$lib/utils/devTuning';
import { encodeDeviceRefs, type DeviceRef } from '$lib/deviceRef';
import { cacheableRange } from '$lib/utils/cacheRange';
import { BLOCK_PX, HEAT_DEFAULTS, Z_MAX, gridMpp, type HeatSettings } from '$lib/utils/heatGrid';
import { RAMPS, entriesFromTop, tileMargin, type Ramp } from '$lib/utils/heatColor';
import type { WorkerRequest, WorkerResult } from '$lib/utils/heatPaint.worker';
import { addFaded, FADE, fadeTo } from '$lib/utils/fade';
import { watchWheel, wheelRests } from '$lib/utils/wheelLevel';

// ── Tuning ───────────────────────────────────────────────────────────────────
/** HeatSettings go to /api/heat; the rest is applied here. */
export type HeatTuning = HeatSettings & {
	/** Per anchor zoom (HEAT_ANCHORS order; `at` gives the zooms between): target fix spacing on the raster, px (default ~4 at z16); picks the tier. */
	stepPx: number[];
	/** Per anchor zoom: box-blur radius on the count raster, px (default: 0). */
	kernel: number[];
	/** Per anchor zoom: line half-width on the count raster, px; a line is 2 * width + 1 px wide. */
	width: number[];
	ramp: Ramp;
	/** Darkening over the basemap, 0..1: the tool's request to the map's darkening (darkening.ts). */
	dim: number;
};
/** The main raster zooms the per-zoom values are set at, finest first (z20 is the Z_MAX row). */
export const HEAT_ANCHORS = [20, 16, 13, 10, 6, 2].map((zr) => Math.min(zr, Z_MAX));
/** A per-anchor value at raster zoom zr: linear between the two anchors around it, the nearest anchor's beyond them. */
function at(values: number[], zr: number): number {
	const lo = HEAT_ANCHORS.findIndex((a) => a <= zr);
	if (lo < 0) return values[HEAT_ANCHORS.length - 1];
	if (lo === 0) return values[0];
	const t = (zr - HEAT_ANCHORS[lo]) / (HEAT_ANCHORS[lo - 1] - HEAT_ANCHORS[lo]);
	return values[lo] + t * (values[lo - 1] - values[lo]);
}
// Set by hand on the map. The filter values sit over HEAT_DEFAULTS;
// the per-zoom arrays are in HEAT_ANCHORS order (z19, 16, 13, 10, 6, 2).
// stopMs 0 leaves the stop filter off, so stopR has no effect until it is raised.
export const HEAT_TUNING: HeatTuning = {
	...HEAT_DEFAULTS,
	maxGapS: 35,
	stopMs: 0,
	stopR: 110,
	stepPx: [0.1, 1, 2, 4, 6, 8],
	kernel: [8, 4, 0.3, 0.1, 0.1, 0.1],
	width: [4, 4, 0.3, 0.3, 0.3, 0.3],
	ramp: 'turbo',
	dim: 0.75
};
const TUNING_KEY = 'km_trackheat_tuning';
/**
 * The tuning in effect: saved tuning (dev only, see devTuning.ts) over the
 * defaults, value by value (one of another shape, a pre-per-zoom scalar, keeps
 * the default).
 */
export function loadHeatTuning(): HeatTuning {
	const out = structuredClone(HEAT_TUNING);
	const saved = readSavedTuning(TUNING_KEY) ?? {};
	const set = out as unknown as Record<string, unknown>;
	for (const [k, d] of Object.entries(HEAT_TUNING)) {
		const v = saved[k];
		if (Array.isArray(d)) {
			// Saved per anchor, or per raster zoom (index 0..Z_MAX) before the anchors: take the anchors' entries.
			const per = Array.isArray(v) && v.length === Z_MAX + 1 ? HEAT_ANCHORS.map((a) => v[a]) : v;
			if (Array.isArray(per)) set[k] = d.map((x, i) => (Number.isFinite(per[i]) ? per[i] : x));
		} else if (k === 'ramp') {
			if (RAMPS.includes(v as (typeof RAMPS)[number])) set[k] = v;
		} else if (Number.isFinite(v)) set[k] = v;
	}
	return out;
}
export function saveHeatTuning(s: HeatTuning): void {
	writeSavedTuning(TUNING_KEY, s);
}

// ── Tiles, blocks and cache ──────────────────────────────────────────────────
interface ServerStats {
	rows: number;
	marginPx: number;
	dbMs: number;
	decodeMs: number;
	rasterMs: number;
}
export interface HeatTier {
	log2M: number;
	distanceM: number;
	minZoom: number;
}
/** What the controls show: the block queue and cache, and the dev panel's timings and zoom. */
export interface HeatStatus {
	cached: number;
	mb: number;
	loading: number;
	queued: number;
	tiles: number;
	tileMs: number;
	last: ServerStats | null;
	lastMs: number;
	/** The raster zoom on screen, for the tuning table's current row. */
	rz: number | null;
	mapZoom: number | null;
}
const SRC = 'trackheat';
const PROTOCOL = 'trackheat';
/**
 * Block edge in raster pixels, and the map tile's size: block (zr, bx, by) is
 * the tile z=zr, x=bx, y=by of the standard grid. The map engine asks for the
 * tiles its frustum needs (pan, tilt, zoom) like for any other raster source;
 * a custom protocol builds each from its block and the 8 around it.
 */
const BLOCK = BLOCK_PX;
/** A browser's connections per host. */
const CONCURRENCY = 6;
/**
 * The order block fetches go in: a preview's block first (a tile's first picture
 * at its own zoom, where the map otherwise shows a lower zoom's tile stretched),
 * then a tile's own window (its full picture), then the colour-scale blocks, which
 * only settle the colours. With the windows first, the previews waited behind all
 * of them: cold, on a phone at z16 in a dense area, the first tile at the
 * view's own zoom came at 9.0 s and the last at 20.0 s.
 */
const FETCH_FIRST = { preview: 0, window: 1, scale: 2 };
/** A failed block is asked for this often (not for a 4xx) before the tile fails. */
const FETCH_TRIES = 3;
/** A render's tiles that failed are asked for again this often, this long after. */
const ASK_AGAIN = 2;
const ASK_AGAIN_MS = 20_000;
/**
 * Bytes of deflated blocks kept. A 512 px block is 11-60 KB deflated (512 KB
 * raw), so this holds a few thousand: every area and zoom looked at while the
 * overlay is on.
 */
const CACHE_BYTES = 96 * 1024 * 1024;
/** Renders (a query with its tuning) remembered for tiles still being asked for. */
const KEEP_RENDERS = 12;
/** Offsets of the 3 x 3 around a block, row-major: the blocks a tile is made from, and the tiles it blends. */
const AROUND: [number, number][] = [-1, 0, 1].flatMap((dy) =>
	[-1, 0, 1].map((dx): [number, number] => [dx, dy])
);
/**
 * The colour-scale blocks come from a tier this many steps coarser than the tile's, which
 * loads faster. On a dense tile, cold: first heat 6.2-7.5 s at the tile's own
 * tier, 4.0-4.5 s at 2 steps (the look within a point), 5.0 s at 4.
 */
const HIST_STEPS = 2;
/** The 5 x 5 blocks whose top counts make a tile's colour scale (the method's neighbourhood, about 2.2 screens of 256 px tiles). */
const SCALE_REACH = 2;
const NEIGHBOURHOOD: [number, number][] = Array.from({ length: 2 * SCALE_REACH + 1 }, (_, j) =>
	Array.from({ length: 2 * SCALE_REACH + 1 }, (_, i): [number, number] => [
		i - SCALE_REACH,
		j - SCALE_REACH
	])
).flat();

/**
 * What tile URLs refer to: the data query and the tuning that shapes the
 * tiles, as they were when the render was made, so a tile is the same
 * whenever it is asked for.
 */
interface Render {
	id: string;
	q: URLSearchParams;
	/** Hash of the data query: the block cache key. */
	qh: string;
	stepPx: number[];
	kernel: number[];
	width: number[];
	ramp: Ramp;
	/** Per block, its top count after the crossing cap (its part in a colour scale); null off the world. */
	tops: Map<string, Promise<number | null>>;
	/** Per tile, its colormap: the log scale over the 5 x 5 blocks around it. */
	maps: Map<string, Promise<Uint16Array>>;
}
interface Fetch {
	key: string;
	url: string;
	ctrl: AbortController;
	/** Tiles waiting for it: it is cancelled when none is. */
	waiters: number;
	started: boolean;
	/** Its place in the queue (FETCH_FIRST): lower goes first. */
	prio: number;
	promise: Promise<ArrayBuffer>;
	resolve: (b: ArrayBuffer) => void;
	reject: (e: unknown) => void;
}
type NoId<T> = T extends unknown ? Omit<T, 'id'> : never;
/** A tile for the map's raster loader: MapLibre takes an ImageBitmap as it is and decodes an ArrayBuffer. */
type Picture = ImageBitmap | ArrayBuffer;
type WorkerAnswer = Exclude<WorkerResult, { error: string }>;
type TileJob = {
	/** The tile the job answers with: the map's request, or the one it follows. */
	url: string;
	rid: string;
	ctrl: AbortController;
	/** The map cancelled the request itself and wants no answer. */
	cancelled: boolean;
};

export interface Heat {
	/** The devices and range drawn; no devices removes the heat layer. */
	/** revision: tileRevision, for another address once more of the range is there. */
	set(devices: DeviceRef[], from: Date, to: Date, revision?: number): void;
	tune(s: HeatTuning): void;
	/** Removes the protocol, workers, fetches, the heat layer and its source. */
	destroy(): void;
}

const abortError = () => new DOMException('Aborted', 'AbortError');
const isAbort = (e: unknown) => e instanceof DOMException && e.name === 'AbortError';

/** djb2 over the query string: the cache keys stay short. */
function hashQuery(s: string): string {
	let h = 5381;
	for (let i = 0; i < s.length; i++) h = (Math.imul(h, 33) + s.charCodeAt(i)) | 0;
	return (h >>> 0).toString(36);
}

/**
 * Shares one computation between the tiles that need it, as a promise kept in
 * `store`. A tile whose map goes away (cancelled) drops its promise for the
 * next one to make, instead of failing them.
 */
async function memo<T>(
	store: Map<string, Promise<T>>,
	key: string,
	signal: AbortSignal,
	make: () => Promise<T>
): Promise<T> {
	for (;;) {
		let p = store.get(key);
		if (!p) {
			p = make();
			store.set(key, p);
			p.catch(() => store.get(key) === p && store.delete(key));
		}
		try {
			return await p;
		} catch (e) {
			if (signal.aborted) throw e;
			if (!isAbort(e)) throw e;
		}
	}
}

let emptyPng: Promise<ArrayBuffer> | null = null;
/** A 1 x 1 transparent tile, for a tile without heat. */
function emptyTile(): Promise<ArrayBuffer> {
	emptyPng ??= new Promise<Blob>((res, rej) => {
		const c = document.createElement('canvas');
		c.width = c.height = 1;
		c.toBlob((b) => (b ? res(b) : rej(new Error('no png'))), 'image/png');
	}).then((b) => b.arrayBuffer());
	return emptyPng.then((b) => b.slice(0));
}

/**
 * Puts the heatmap on a map. The protocol goes in as soon as the
 * style takes a layer: at once, else on style.load (isStyleLoaded is also false
 * while any tile arrives). `set` and `tune` before that are kept and applied
 * then. Blocks are cached for as long as it is mounted, not cleared when
 * devices or range change, so switching back finds them.
 */
export function mountHeat(
	m: maplibregl.Map,
	tiers: HeatTier[],
	initial: HeatTuning,
	onstatus: (s: HeatStatus) => void = () => {}
): Heat {
	let s = initial;
	let devices: DeviceRef[] = [];
	let tStart = new Date(0);
	let tEnd = new Date(0);
	let revision = 0;
	let up = false;
	let gone = false;
	let unwatch = () => {};

	/**
	 * Deflated line counts per block, keyed by query hash, zoom, tier and block;
	 * Map order is least recently used first.
	 */
	const cache = new Map<string, ArrayBuffer>();
	let cacheBytes = 0;
	const renders = new Map<string, Render>();
	const fetches = new Map<string, Fetch>();
	let fetchQueue: Fetch[] = [];
	let active = 0;
	const status: HeatStatus = {
		cached: 0,
		mb: 0,
		loading: 0,
		queued: 0,
		tiles: 0,
		tileMs: 0,
		last: null,
		lastMs: 0,
		rz: null,
		mapZoom: null
	};
	const emit = () => !gone && onstatus({ ...status });

	function count(): void {
		status.cached = cache.size;
		status.mb = Math.round(cacheBytes / 1048576);
		status.loading = active;
		status.queued = fetchQueue.length;
		emit();
	}

	function blockKey(zr: number, tier: HeatTier, bx: number, by: number, hash: string): string {
		return `${hash}|${zr}/${tier.log2M}/${bx}/${by}`;
	}

	function cacheGet(key: string): ArrayBuffer | undefined {
		const v = cache.get(key);
		if (v) {
			cache.delete(key);
			cache.set(key, v);
		}
		return v;
	}

	function cacheDrop(key: string): void {
		const v = cache.get(key);
		if (!v) return;
		cacheBytes -= v.byteLength;
		cache.delete(key);
	}

	function cachePut(key: string, v: ArrayBuffer): void {
		cacheDrop(key);
		cache.set(key, v);
		cacheBytes += v.byteLength;
		while (cacheBytes > CACHE_BYTES && cache.size) cacheDrop(cache.keys().next().value!);
	}

	/** Devices, range and settings: everything a block depends on besides where it is. */
	function baseQuery(): URLSearchParams | null {
		if (devices.length === 0) return null;
		const [start, end] = cacheableRange(tStart, tEnd);
		const q = new URLSearchParams({
			device_ids: encodeDeviceRefs(devices),
			t_start: start.toISOString(),
			t_end: end.toISOString()
		});
		for (const k of Object.keys(HEAT_DEFAULTS) as (keyof HeatSettings)[]) q.set(k, String(s[k]));
		if (revision) q.set('rev', String(revision));
		return q;
	}

	/** Largest tier spacing <= the zoom's stepPx raster pixels; the finest tier if none fits. */
	function pickTier(rasterMpp: number, zr: number, stepPx: number[]): HeatTier {
		// An emptied input is null and 0 picks nothing: either would fall to the finest tier at any zoom.
		const tuned = at(stepPx, zr);
		const step = tuned > 0 ? tuned : at(HEAT_TUNING.stepPx, zr);
		const fits = tiers
			.filter((t) => t.distanceM <= step * rasterMpp)
			.sort((a, c) => c.distanceM - a.distanceM);
		return fits[0] ?? [...tiers].sort((a, c) => a.distanceM - c.distanceM)[0];
	}

	/** The map's whole raster zoom: device pixels rounded, capped at Z_MAX. */
	function rasterZoom(): number {
		return Math.max(
			0,
			Math.min(Math.round(m.getZoom() + Math.log2(window.devicePixelRatio || 1)), Z_MAX)
		);
	}

	/** The tier the colour-scale blocks of a tile of this tier are read at. */
	function histTier(tier: HeatTier): HeatTier {
		const coarsest = Math.max(...tiers.map((t) => t.log2M));
		return tiers.find((t) => t.log2M === Math.min(tier.log2M + HIST_STEPS, coarsest)) ?? tier;
	}

	/** The tier of the block at (bx, by) of zoom zr. */
	function tierAt(r: Render, zr: number, bx: number, by: number): HeatTier {
		const g = { zr, x0: bx * BLOCK, y0: by * BLOCK, w: BLOCK, h: BLOCK };
		return pickTier(gridMpp(g), zr, r.stepPx);
	}

	// ── Block fetches ───────────────────────────────────────────────────────────
	/**
	 * One block's deflated counts, from the cache or fetched (shared by every tile
	 * that needs it); null off the world. With a margin the window is that many
	 * px bigger on every side: a tile's own read. `prio` orders the queue
	 * (FETCH_FIRST).
	 */
	function getBlock(
		r: Render,
		zr: number,
		tier: HeatTier,
		bx: number,
		by: number,
		signal: AbortSignal,
		margin = 0,
		prio = margin ? FETCH_FIRST.window : FETCH_FIRST.scale
	): Promise<ArrayBuffer | null> {
		const n = 2 ** zr;
		if (bx < 0 || by < 0 || bx >= n || by >= n) return Promise.resolve(null);
		const key = blockKey(zr, tier, bx, by, r.qh) + (margin ? `/m${margin}` : '');
		const hit = cacheGet(key);
		if (hit) return Promise.resolve(hit);
		let f = fetches.get(key);
		if (!f) {
			const bq = new URLSearchParams(r.q);
			bq.set('zr', String(zr));
			bq.set('x0', String(bx * BLOCK - margin));
			bq.set('y0', String(by * BLOCK - margin));
			bq.set('w', String(BLOCK + 2 * margin));
			bq.set('h', String(BLOCK + 2 * margin));
			bq.set('tier', String(tier.log2M));
			let resolve!: (b: ArrayBuffer) => void;
			let reject!: (e: unknown) => void;
			const promise = new Promise<ArrayBuffer>((res, rej) => {
				resolve = res;
				reject = rej;
			});
			promise.catch(() => {});
			f = {
				key,
				url: `/api/heat?${bq}`,
				ctrl: new AbortController(),
				waiters: 0,
				started: false,
				prio,
				promise,
				resolve,
				reject
			};
			fetches.set(key, f);
			enqueue(f);
			// After the map has asked for all its tiles, in one task: started here, the
			// first tile's window and scale blocks took every slot before the other
			// tiles' previews were in the queue.
			queueMicrotask(pumpFetches);
		} else if (!f.started && prio < f.prio) {
			// A colour-scale block a preview now waits for moves up.
			fetchQueue = fetchQueue.filter((x) => x !== f);
			f.prio = prio;
			enqueue(f);
		}
		return waitFor(f, signal);
	}

	/** Into the queue behind the fetches of its priority or a lower one. */
	function enqueue(f: Fetch): void {
		const i = fetchQueue.findIndex((x) => x.prio > f.prio);
		if (i < 0) fetchQueue.push(f);
		else fetchQueue.splice(i, 0, f);
	}

	function waitFor(f: Fetch, signal: AbortSignal): Promise<ArrayBuffer> {
		return new Promise((resolve, reject) => {
			if (signal.aborted) return reject(abortError());
			f.waiters++;
			let released = false;
			const release = () => {
				if (released) return false;
				released = true;
				signal.removeEventListener('abort', onAbort);
				f.waiters--;
				return true;
			};
			const onAbort = () => {
				if (!release()) return;
				if (f.waiters <= 0) cancelFetch(f);
				reject(abortError());
			};
			signal.addEventListener('abort', onAbort, { once: true });
			f.promise.then(
				(v) => release() && resolve(v),
				(e) => release() && reject(e)
			);
		});
	}

	function cancelFetch(f: Fetch): void {
		if (f.started) {
			f.ctrl.abort();
			return;
		}
		fetchQueue = fetchQueue.filter((x) => x !== f);
		fetches.delete(f.key);
		f.reject(abortError());
		count();
	}

	function pumpFetches(): void {
		while (!gone && active < CONCURRENCY && fetchQueue.length) {
			const f = fetchQueue.shift()!;
			f.started = true;
			active++;
			runFetch(f).finally(() => {
				active--;
				fetches.delete(f.key);
				pumpFetches();
			});
		}
		count();
	}

	async function runFetch(f: Fetch): Promise<void> {
		const t0 = performance.now();
		let err: unknown;
		for (let attempt = 0; attempt < FETCH_TRIES; attempt++) {
			try {
				const r = await fetch(f.url, { credentials: 'include', signal: f.ctrl.signal });
				if (!r.ok) {
					const e = new Error(`${r.status} ${await r.text()}`);
					if (r.status < 500) return f.reject(e);
					throw e;
				}
				// Deflated, no Content-Encoding: cached as it came, inflated in the worker.
				const buf = await r.arrayBuffer();
				if (!r.headers.get('Cache-Control')?.includes('no-store')) cachePut(f.key, buf);
				status.last = JSON.parse(r.headers.get('X-Heat-Stats') ?? 'null');
				status.lastMs = Math.round(performance.now() - t0);
				return f.resolve(buf);
			} catch (e) {
				if (isAbort(e)) return f.reject(e);
				err = e;
				await new Promise((res) => setTimeout(res, 400 * 2 ** attempt));
				if (f.ctrl.signal.aborted) return f.reject(abortError());
			}
		}
		console.error('trackheat', err);
		f.reject(err);
	}

	// ── The workers ─────────────────────────────────────────────────────────────
	/** Histogram and tile jobs are independent: a few workers take them side by side. */
	const POOL = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
	let workers: { w: Worker; busy: number }[] = [];
	let workerSeq = 0;
	const workerWaits = new Map<
		number,
		{ resolve: (r: WorkerAnswer) => void; reject: (e: Error) => void; slot: { busy: number } }
	>();

	function callWorker(req: NoId<WorkerRequest>): Promise<WorkerAnswer> {
		return new Promise((resolve, reject) => {
			if (!workers.length) return reject(new Error('heat worker gone'));
			// The least busy worker: jobs differ in size, a round robin would queue behind a long one.
			const slot = workers.reduce((a, b) => (b.busy < a.busy ? b : a));
			const id = ++workerSeq;
			slot.busy++;
			workerWaits.set(id, { resolve, reject, slot });
			slot.w.postMessage({ ...req, id } as WorkerRequest);
		});
	}

	function onWorkerMessage(e: MessageEvent<WorkerResult>): void {
		const w = workerWaits.get(e.data.id);
		if (!w) return;
		workerWaits.delete(e.data.id);
		w.slot.busy--;
		if ('error' in e.data) w.reject(new Error(e.data.error));
		else w.resolve(e.data);
	}

	function failWorker(why: string): void {
		for (const w of workerWaits.values()) w.reject(new Error(why));
		workerWaits.clear();
		for (const slot of workers) slot.busy = 0;
	}

	// ── Tiles ───────────────────────────────────────────────────────────────────
	/** A block's top count after the crossing cap, once per block; null off the world. */
	function topFor(
		r: Render,
		z: number,
		tier: HeatTier,
		bx: number,
		by: number,
		signal: AbortSignal
	): Promise<number | null> {
		const coarse = histTier(tier);
		return memo(r.tops, blockKey(z, coarse, bx, by, r.qh), signal, async () => {
			const block = await getBlock(r, z, coarse, bx, by, signal);
			const res = await callWorker({ type: 'top', block });
			if (res.type !== 'top') throw new Error('bad heat worker answer');
			return res.top;
		});
	}

	/**
	 * The colormap of tile (tx, ty): a log scale up to the top processed count of
	 * the 5 x 5 blocks around it (the method's neighbourhood, a little over a
	 * screen). It depends on those blocks only, so a tile is the same whenever it
	 * is made.
	 */
	function mapFor(
		r: Render,
		z: number,
		tier: HeatTier,
		tx: number,
		ty: number,
		signal: AbortSignal
	): Promise<Uint16Array> {
		return memo(r.maps, `${z}/${tier.log2M}/${tx}/${ty}`, signal, async () => {
			const tops = await Promise.all(
				NEIGHBOURHOOD.map(([dx, dy]) => topFor(r, z, tier, tx + dx, ty + dy, signal))
			);
			const inWorld = tops.filter((t): t is number => t !== null);
			return entriesFromTop(inWorld.length ? Math.max(...inWorld) : null);
		});
	}

	/**
	 * The picture of tile z/x/y of a render (a 1 x 1 PNG without heat): its window with
	 * a margin (one read), and the colormaps of the 9 tiles around to blend (their
	 * 7 x 7 blocks' top counts). A preview (&p=1) is the tile's own colour-scale block, a coarser tier read for the
	 * colour scale anyway, coloured by its own counts: on screen while the full tile,
	 * started here too, waits for its 49 blocks.
	 */
	async function renderTile(url: string, signal: AbortSignal): Promise<Picture> {
		const t = /^trackheat:\/\/(\d+)\/(\d+)\/(\d+)\?r=(\w+)(&p=1)?$/.exec(url);
		if (!t) throw new Error(`bad heat tile url ${url}`);
		const [z, x, y] = [Number(t[1]), Number(t[2]), Number(t[3])];
		const r = renders.get(t[4]);
		if (!r) throw new Error('heat render gone');
		const tier = tierAt(r, z, x, y);
		const kernel = at(r.kernel, z);
		const width = at(r.width, z);
		let res: WorkerAnswer;
		if (t[5]) {
			startAhead(url.slice(0, -4));
			const [block, top] = await Promise.all([
				getBlock(r, z, histTier(tier), x, y, signal, 0, FETCH_FIRST.preview),
				topFor(r, z, tier, x, y, signal)
			]);
			if (signal.aborted) throw abortError();
			const own = entriesFromTop(top);
			res = await callWorker({
				type: 'tile',
				window: block,
				maps: AROUND.map(() => own),
				kernel,
				width,
				ramp: r.ramp,
				margin: 0
			});
		} else {
			const [window, maps] = await Promise.all([
				getBlock(r, z, tier, x, y, signal, tileMargin(kernel, width)),
				Promise.all(AROUND.map(([dx, dy]) => mapFor(r, z, tier, x + dx, y + dy, signal)))
			]);
			if (signal.aborted) throw abortError();
			const t0 = performance.now();
			res = await callWorker({ type: 'tile', window, maps, kernel, width, ramp: r.ramp });
			status.tileMs = Math.round(performance.now() - t0);
			status.tiles++;
			emit();
		}
		if (res.type !== 'tile') throw new Error('bad heat worker answer');
		return res.image ?? emptyTile();
	}

	/** Full tiles begun when their preview was asked for, by URL, taken once by the map's request. */
	const ahead = new Map<string, { rid: string; pic: Promise<Picture>; ctrl: AbortController }>();
	function startAhead(url: string): void {
		if (ahead.has(url)) return;
		const ctrl = new AbortController();
		const pic = renderTile(url, ctrl.signal);
		pic.catch(() => {});
		ahead.set(url, { rid: /[?&]r=(\w+)/.exec(url)?.[1] ?? '', pic, ctrl });
	}

	function dropAhead(url: string): void {
		ahead.get(url)?.ctrl.abort();
		ahead.delete(url);
	}

	/** Tile jobs under way. */
	const tileJobs = new Set<TileJob>();

	/**
	 * The map's tile loader for trackheat://z/x/y?r=<render>. Every promise settles,
	 * a cancelled one by rejecting: MapLibre holds one of its 16 image request slots
	 * until then, and with all 16 held no tile loads any more.
	 */
	function loadTile(
		params: maplibregl.RequestParameters,
		abort: AbortController
	): Promise<maplibregl.GetResourceResponse<Picture>> {
		const job: TileJob = {
			url: params.url,
			rid: /[?&]r=(\w+)/.exec(params.url)?.[1] ?? '',
			ctrl: new AbortController(),
			cancelled: false
		};
		tileJobs.add(job);
		const pre = ahead.get(params.url);
		ahead.delete(params.url);
		return new Promise((resolve, reject) => {
			abort.signal.addEventListener('abort', () => {
				job.cancelled = true;
				job.ctrl.abort();
				// Begun for this tile and not asked for by the map yet: nothing else stops it.
				if (params.url.endsWith('&p=1')) dropAhead(params.url.slice(0, -4));
				reject(abort.signal.reason);
			});
			// While a wheel zoom goes on a tile waits, unasked of the server; the map shows what it
			// has, stretched. An aborted one must not reach renderTile, which begins its full tile.
			const pic =
				pre?.pic ??
				wheelRests(m, job.ctrl.signal).then(() => renderTile(params.url, job.ctrl.signal));
			settle(job, pic, (data) => resolve({ data }), reject);
		});
	}

	/**
	 * Answers the map once pic settles, with the tile the source shows at that
	 * address now: a job of an older render, or a preview once the full tiles are
	 * in, follows that tile instead. The map reloads a tile without cancelling its
	 * request under way, so an old picture landing after the new one would stay.
	 */
	function settle(
		job: TileJob,
		pic: Promise<Picture>,
		done: (picture: Picture) => void,
		fail: (error: Error) => void
	): void {
		pic
			.catch((e: unknown) => (e instanceof Error ? e : new Error(String(e))))
			.then((res) => {
				if (job.cancelled) return void tileJobs.delete(job);
				const want = shownUrl(job.url);
				if (want && want !== job.url) {
					job.url = want;
					job.rid = currentRid;
					startAhead(want);
					return settle(job, ahead.get(want)!.pic, done, fail);
				}
				tileJobs.delete(job);
				if (!(res instanceof Error)) return done(res);
				if (isAbort(res) || !askAgain()) return fail(res);
				emptyTile().then(done, fail);
			});
	}

	/**
	 * Asks again for failed tiles after a while, ASK_AGAIN times per render: a read
	 * cut off by the database's timeout has warmed its pages and may get through.
	 * False with no goes left. Until then a failed one answers as empty; blocks
	 * that came are in the cache.
	 */
	let again: ReturnType<typeof setTimeout> | null = null;
	let asked = { rid: '', times: 0 };
	function askAgain(): boolean {
		if (asked.rid !== currentRid) asked = { rid: currentRid, times: 0 };
		if (gone) return false;
		if (again) return true;
		if (asked.times >= ASK_AGAIN) return false;
		again = setTimeout(() => {
			again = null;
			asked.times++;
			if (!shownTiles || removal || !m.getSource(SRC)) return;
			(m.getSource(SRC) as maplibregl.RasterTileSource).setTiles([shownTiles]);
		}, ASK_AGAIN_MS);
		return true;
	}

	/** The source's tile URL at url's address now; null with no render shown. */
	function shownUrl(url: string): string | null {
		const a = /^trackheat:\/\/(\d+)\/(\d+)\/(\d+)/.exec(url);
		if (!a || !up || !shownTiles) return null;
		return shownTiles.replace('{z}', a[1]).replace('{x}', a[2]).replace('{y}', a[3]);
	}

	// ── Showing a render ────────────────────────────────────────────────────────
	let currentRid = '';
	/** The source's tile URL template now: the shown render's previews or full tiles. */
	let shownTiles = '';
	/** The handler that switches the source from previews to full tiles, for the render shown. */
	let fullAfterPreview: (e: maplibregl.MapSourceDataEvent) => void = () => {};

	/** The removal after a fade-out (fadeSource); a render before it takes the layer back. */
	let removal: ReturnType<typeof setTimeout> | null = null;
	function removeSource(): void {
		if (removal) clearTimeout(removal);
		removal = null;
		shownTiles = '';
		m.off('sourcedata', fullAfterPreview);
		if (m.getLayer(SRC)) m.removeLayer(SRC);
		if (m.getSource(SRC)) m.removeSource(SRC);
	}
	/** Nothing to draw: the layer fades out (fade.ts), then goes. */
	function fadeSource(): void {
		if (removal) return;
		if (!m.getLayer(SRC)) return removeSource();
		fadeTo(m, SRC, 0);
		removal = setTimeout(removeSource, FADE.ms);
	}

	/**
	 * One source; a new render is a new tile URL on it. The map reloads its tiles in
	 * place, each keeping the old picture until its new one is drawn, so a new range
	 * or setting replaces the heat tile by tile, with no gap and no old heat showing
	 * through a new tile. Tiles of an older render still being drawn stop and answer
	 * with the new render's tile: landing after their replacement, they would put
	 * the old picture back.
	 */
	function showRender(r: Render): void {
		// Stops their work; each still answers, with the new render's tile (settle).
		for (const job of tileJobs) if (job.rid !== r.id) job.ctrl.abort();
		for (const [url, a] of ahead) {
			if (a.rid === r.id) continue;
			a.ctrl.abort();
			ahead.delete(url);
		}
		// Previews first; once they are all in, the full tiles replace them in place.
		const full = `${PROTOCOL}://{z}/{x}/{y}?r=${r.id}`;
		const replace = (url: string) => {
			shownTiles = url;
			(m.getSource(SRC) as maplibregl.RasterTileSource).setTiles([url]);
		};
		const onData = (e: maplibregl.MapSourceDataEvent) => {
			if (e.sourceId !== SRC || !e.tile || !m.isSourceLoaded(SRC) || currentRid !== r.id) return;
			m.off('sourcedata', onData);
			replace(full);
		};
		m.off('sourcedata', fullAfterPreview);
		fullAfterPreview = onData;
		m.on('sourcedata', onData);
		const tiles = [`${full}&p=1`];
		if (m.getSource(SRC)) {
			if (removal) {
				clearTimeout(removal);
				removal = null;
				fadeTo(m, SRC, 1);
			}
			replace(tiles[0]);
			return;
		}
		shownTiles = tiles[0];
		m.addSource(SRC, {
			type: 'raster',
			tiles,
			// The tile is one raster pixel per device pixel at its zoom.
			tileSize: BLOCK / (window.devicePixelRatio || 1),
			minzoom: 0,
			maxzoom: Z_MAX
		});
		// The layer fades in as a whole (fade.ts). No per-tile fade: MapLibre starts a
		// tile's fade from transparent on every load, a reload in place too, and when a
		// zoom-out swaps child tiles for their parent, so it blinked tiles already drawn.
		addFaded(
			m,
			{
				id: SRC,
				type: 'raster',
				source: SRC,
				paint: { 'raster-fade-duration': 0, 'raster-resampling': 'linear' }
			},
			'raster-opacity',
			1
		);
	}

	let timer: ReturnType<typeof setTimeout> | null = null;
	/**
	 * Changes wait 250 ms so a dragged slider makes one render, not one per step;
	 * the first render does not wait, nothing is on screen to keep.
	 */
	function scheduleRender(): void {
		if (!up) return;
		if (timer) clearTimeout(timer);
		timer = null;
		if (!m.getSource(SRC)) applyRender();
		else timer = setTimeout(applyRender, 250);
	}

	function applyRender(): void {
		if (!up) return;
		const q = baseQuery();
		if (!q) {
			currentRid = '';
			fadeSource();
			return;
		}
		const tuning = {
			stepPx: [...s.stepPx],
			kernel: [...s.kernel],
			width: [...s.width],
			ramp: s.ramp
		};
		const id = hashQuery(`${q}|${JSON.stringify(tuning)}`);
		if (id === currentRid) return;
		currentRid = id;
		const r: Render = {
			id,
			q,
			qh: hashQuery(q.toString()),
			...tuning,
			tops: new Map(),
			maps: new Map()
		};
		renders.set(id, r);
		for (const old of renders.keys()) {
			if (renders.size <= KEEP_RENDERS) break;
			if (old !== id) renders.delete(old);
		}
		showRender(r);
	}

	// The tiles follow the map by themselves: a move needs only the readouts.
	const onMove = () => {
		const z = Math.round(m.getZoom() * 100) / 100;
		const rz = rasterZoom();
		if (z === status.mapZoom && rz === status.rz) return;
		status.mapZoom = z;
		status.rz = rz;
		emit();
	};

	const ready = () => {
		if (up || gone) return;
		if (!m.getStyle()) return; // not done loading: style.load calls again
		m.off('style.load', ready);
		up = true;
		workers = Array.from({ length: POOL }, () => {
			const w = new Worker(new URL('./heatPaint.worker.ts', import.meta.url), { type: 'module' });
			w.onmessage = onWorkerMessage;
			w.onerror = (ev) => failWorker(ev.message);
			return { w, busy: 0 };
		});
		maplibregl.addProtocol(PROTOCOL, loadTile);
		unwatch = watchWheel(m);
		m.on('move', onMove);
		onMove();
		scheduleRender();
	};
	m.on('style.load', ready);
	ready();

	return {
		set(d, from, to, rev = 0) {
			revision = rev;
			devices = d;
			tStart = from;
			tEnd = to;
			scheduleRender();
		},
		tune(next) {
			s = next;
			scheduleRender();
		},
		destroy() {
			gone = true;
			if (again) clearTimeout(again);
			m.off('style.load', ready);
			if (!up) return;
			up = false;
			m.off('move', onMove);
			unwatch();
			if (timer) clearTimeout(timer);
			// The map cancels its own tile requests with the source, then the protocol goes.
			removeSource();
			maplibregl.removeProtocol(PROTOCOL);
			for (const f of fetches.values()) f.ctrl.abort();
			fetches.clear();
			fetchQueue = [];
			failWorker('heat worker stopped');
			for (const { w } of workers) w.terminate();
			workers = [];
			for (const job of tileJobs) job.ctrl.abort();
			for (const a of ahead.values()) a.ctrl.abort();
			ahead.clear();
			renders.clear();
			currentRid = '';
		}
	};
}
