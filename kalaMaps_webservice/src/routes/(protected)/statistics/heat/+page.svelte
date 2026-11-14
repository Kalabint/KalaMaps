<script lang="ts">
	/**
	 * A track heatmap over one person's tracks, drawn as a raster tile layer.
	 * /api/heat filters and rasterizes a 512 px block of the global pixel grid
	 * (lib/utils/heatGrid.ts) into line counts; a custom tile protocol builds
	 * each map tile from its block and the 8 around it (blur, colour: in the
	 * heatPaint worker). Normalisation: a log scale per tile up to the top count
	 * of the 5 x 5 blocks around it, blended between the four nearest tile centres. The
	 * map engine covers pan, tilt and zoom as it does for the basemap.
	 */
	import { onMount } from 'svelte';
	import { get } from 'svelte/store';
	import { browser } from '$app/environment';
	import { page } from '$app/stores';
	import { formatPeriod, parsePeriod, urlSlice } from '$lib/utils/urlState';
	import maplibregl from 'maplibre-gl';
	import MapWorkspace from '$lib/components/map/MapWorkspace.svelte';
	import { FOG_DEFAULTS, veilBackdrop, veilPaint } from '$lib/utils/fogLayer';
	import DevicePanel from '$lib/components/map/DevicePanel.svelte';
	import StatsPanel from '$lib/components/stats/StatsPanel.svelte';
	import TrackRange from '$lib/components/stats/TrackRange.svelte';
	import { ALL_FROM } from '$lib/components/map/DatePanel.svelte';
	import { selectedDevices, selectStartDevice } from '$lib/stores/devices';
	import { showDisabledDevices } from '$lib/stores/ui';
	import { setDeviceOrder } from '$lib/utils/deviceColor';
	import { getInitialViewState } from '$lib/utils/viewStateUrl';
	import { dayLabel } from '$lib/utils/dayLabel';
	import { USER_PREFS_DEFAULTS } from '$lib/userPrefs';
	import { deviceRefKey, encodeDeviceRefs } from '$lib/deviceRef';
	import {
		STATS_TOOLS,
		lastStatsTool,
		rememberStatsTool,
		statsMenuRequest
	} from '$lib/components/stats/tools';
	import { HEAT_DEFAULTS, Z_MAX, gridMpp, type HeatSettings } from '$lib/utils/heatGrid';
	import { RAMPS, entriesFromHist, tileMargin, type Ramp } from '$lib/utils/heatColor';
	import type { WorkerRequest, WorkerResult } from '$lib/utils/heatPaint.worker';
	import type { FrontendDevice } from '../../layout-helpers';
	import type { SessionUser } from '$lib/types';

	interface PageData {
		user: SessionUser;
		mapDefaults: { latitude: number; longitude: number; zoom: number };
		tiers: { log2M: number; distanceM: number; minZoom: number }[];
		authorizedDevices?: FrontendDevice[];
		serverNames?: Record<string, string>;
	}
	export let data: PageData;

	// ── Devices and range, as the fog page ───────────────────────────────────────
	const tripUrl = urlSlice('trip');
	const rangeUrl = urlSlice('range');
	const linkedPeriod = parsePeriod(rangeUrl.read(get(page).url).period);
	// All by default: the same start as the All preset, so both are one cache entry.
	let t_start: Date = linkedPeriod?.[0] ?? ALL_FROM;
	let t_end: Date = linkedPeriod?.[1] ?? new Date();
	$: hideDisabledPref = (data.user?.prefs ?? USER_PREFS_DEFAULTS).hideDisabledDevices;
	$: visibleDevices = (data.authorizedDevices ?? []).filter(
		(d) => !hideDisabledPref || $showDisabledDevices || !d.disabled
	);
	$: setDeviceOrder(
		(data.authorizedDevices ?? []).map((d) => ({ serverId: d.serverId, deviceId: d.id }))
	);
	$: disabledCount = hideDisabledPref
		? (data.authorizedDevices ?? []).filter((d) => d.disabled).length
		: 0;
	let mounted = false;
	onMount(() => {
		const restore = selectStartDevice(
			[tripUrl.read(get(page).url).device, data.user?.prefs?.mainDevice],
			(data.authorizedDevices ?? []).map((d) => ({ serverId: d.serverId, deviceId: d.id }))
		);
		mounted = true;
		return restore;
	});
	$: if (mounted) rangeUrl.write({ period: formatPeriod(t_start, t_end) });
	$: if (mounted && $selectedDevices.length === 1)
		tripUrl.write({ device: deviceRefKey($selectedDevices[0]) });

	// ── Tool menu (see stats/tools.ts) ───────────────────────────────────────────
	const TOOL = STATS_TOOLS.find((t) => t.href === '/statistics/heat')!;
	let menuOpen = false;
	if (browser) {
		menuOpen = lastStatsTool() === null;
		rememberStatsTool(TOOL.href);
	}
	$: if (browser && $statsMenuRequest > 0) {
		menuOpen = !menuOpen;
		statsMenuRequest.set(0);
	}
	let filtersOpen = true;

	const initialViewState = getInitialViewState({
		longitude: data.mapDefaults.longitude,
		latitude: data.mapDefaults.latitude,
		zoom: data.mapDefaults.zoom,
		pitch: 0,
		bearing: 0
	});

	// ── Tuning ───────────────────────────────────────────────────────────────────
	/** HeatSettings go to /api/heat; the rest is applied here. */
	type Settings = HeatSettings & {
		/** Per anchor zoom (ANCHORS order; `at` gives the zooms between): target fix spacing on the raster, px (default ~4 at z16); picks the tier. */
		stepPx: number[];
		/** Per anchor zoom: box-blur radius on the count raster, px (default: 0). */
		kernel: number[];
		/** Per anchor zoom: line half-width on the count raster, px; a line is 2 * width + 1 px wide. */
		width: number[];
		ramp: Ramp;
		/** Darkening over the basemap, 0..1. */
		dim: number;
	};
	/** The main raster zooms the per-zoom values are set at, finest first (z20 is the Z_MAX row). */
	const ANCHORS = [20, 16, 13, 10, 6, 2].map((zr) => Math.min(zr, Z_MAX));
	/** A per-anchor value at raster zoom zr: linear between the two anchors around it, the nearest anchor's beyond them. */
	function at(values: number[], zr: number): number {
		const lo = ANCHORS.findIndex((a) => a <= zr);
		if (lo < 0) return values[ANCHORS.length - 1];
		if (lo === 0) return values[0];
		const t = (zr - ANCHORS[lo]) / (ANCHORS[lo - 1] - ANCHORS[lo]);
		return values[lo] + t * (values[lo - 1] - values[lo]);
	}
	const DEFAULTS: Settings = {
		...HEAT_DEFAULTS,
		stepPx: ANCHORS.map(() => 4),
		// Set by eye on the map: wide and soft from z13 up, where the
		// finest tier's fixes are 8 m apart, i.e. 1 px at z13 and 79 px at z19.
		kernel: [10, 7.5, 5, 1, 0.5, 0.5],
		width: [10, 7.5, 5, 1, 1, 1],
		ramp: 'turbo',
		dim: 0.75
	};
	const TUNING_KEY = 'km_trackheat_tuning';
	/** Saved tuning over the defaults, value by value: one of another shape (a pre-per-zoom scalar) keeps the default. */
	function loadTuning(): Settings {
		const out = structuredClone(DEFAULTS);
		try {
			const saved = JSON.parse(localStorage.getItem(TUNING_KEY) ?? 'null') ?? {};
			const set = out as unknown as Record<string, unknown>;
			for (const [k, d] of Object.entries(DEFAULTS)) {
				const v = saved[k];
				if (Array.isArray(d)) {
					// Saved per anchor, or per raster zoom (index 0..Z_MAX) before the anchors: take the anchors' entries.
					const per = Array.isArray(v) && v.length === Z_MAX + 1 ? ANCHORS.map((a) => v[a]) : v;
					if (Array.isArray(per)) set[k] = d.map((x, i) => (Number.isFinite(per[i]) ? per[i] : x));
				} else if (k === 'ramp') {
					if (RAMPS.includes(v)) set[k] = v;
				} else if (Number.isFinite(v)) set[k] = v;
			}
		} catch {
			// Unreadable: the defaults.
		}
		return out;
	}
	// The tuning panel is dev-only (hidden in production), so per-user tuning only
	// exists under `vite dev`. In production DEFAULTS are authoritative: don't read
	// or write the saved tuning, so a browser's stale saved value can't override
	// the baked-in settings.
	let s: Settings = browser && import.meta.env.DEV ? loadTuning() : structuredClone(DEFAULTS);
	$: if (browser && import.meta.env.DEV) localStorage.setItem(TUNING_KEY, JSON.stringify(s));
	/**
	 * The dim is the fog page's veil at s.dim, from the same helpers: the layer
	 * paint, and the map container's background, which shows through the
	 * transparent canvas until the style draws (the white flash, 9610d71).
	 */
	$: dimPaint = veilPaint({ ...FOG_DEFAULTS, veil: s.dim });
	$: dimBackdrop = veilBackdrop({ ...FOG_DEFAULTS, veil: s.dim });

	// ── Tiles, blocks and cache ──────────────────────────────────────────────────
	interface ServerStats {
		rows: number;
		marginPx: number;
		dbMs: number;
		decodeMs: number;
		rasterMs: number;
	}
	type Tier = PageData['tiers'][number];
	const SRC = 'trackheat';
	const PROTOCOL = 'trackheat';
	const DIM = 'trackheat-dim';
	/**
	 * Block edge in raster pixels, and the map tile's size: block (zr, bx, by) is
	 * the tile z=zr, x=bx, y=by of the standard grid. The map engine asks for the
	 * tiles its frustum needs (pan, tilt, zoom) like for any other raster source;
	 * a custom protocol builds each from its block and the 8 around it.
	 */
	const BLOCK = 512;
	/** A browser's connections per host. */
	const CONCURRENCY = 6;
	/** A failed block is asked for this often (not for a 4xx) before the tile fails. */
	const FETCH_TRIES = 3;
	/**
	 * Bytes of deflated blocks kept. A 512 px block is 11-60 KB deflated (512 KB
	 * raw), so this holds a few thousand: every area and zoom looked at in a
	 * session.
	 */
	const CACHE_BYTES = 96 * 1024 * 1024;
	/** Renders (a query with its tuning) remembered for tiles still being asked for. */
	const KEEP_RENDERS = 12;
	/** Offsets of the 3 x 3 around a block, row-major: the blocks a tile is made from, and the tiles it blends. */
	const AROUND: [number, number][] = [-1, 0, 1].flatMap((dy) =>
		[-1, 0, 1].map((dx): [number, number] => [dx, dy])
	);
	/**
	 * The histograms come from a tier this many steps coarser than the tile's, which
	 * loads several times faster. Measured on the hot spot, cold: first
	 * heat 6.2-7.5 s at the tile's own tier, 4.0-4.5 s at 2 steps (the look within
	 * a point), 5.0 s at 4 (heat share +2.7 points, whites +5.6 on a pan).
	 */
	const HIST_STEPS = 2;
	/** The 5 x 5 blocks whose histograms make a tile's colour scale (the method's neighbourhood, about 2.2 screens of 256 px tiles). */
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
		/** Per block, the histogram of its processed counts (its part in a colour scale). */
		hists: Map<string, Promise<Uint32Array>>;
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
		promise: Promise<ArrayBuffer>;
		resolve: (b: ArrayBuffer) => void;
		reject: (e: unknown) => void;
	}

	let map: maplibregl.Map | null = null;
	/**
	 * Deflated line counts per block, keyed by query hash, zoom, tier and block;
	 * Map order is least recently used first. Not cleared when devices or range
	 * change, so switching back finds them.
	 */
	const cache = new Map<string, ArrayBuffer>();
	let cacheBytes = 0;
	const renders = new Map<string, Render>();
	const fetches = new Map<string, Fetch>();
	let fetchQueue: Fetch[] = [];
	let active = 0;
	let tally = { cached: 0, mb: 0, loading: 0, queued: 0 };
	let last: ServerStats | null = null;
	let lastMs = 0;
	let tileMs = 0;
	let tiles = 0;

	function count(): void {
		tally = {
			cached: cache.size,
			mb: Math.round(cacheBytes / 1048576),
			loading: active,
			queued: fetchQueue.length
		};
	}

	function blockKey(zr: number, tier: Tier, bx: number, by: number, hash: string): string {
		return `${hash}|${zr}/${tier.log2M}/${bx}/${by}`;
	}

	/** djb2 over the query string: the cache keys stay short. */
	function hashQuery(s: string): string {
		let h = 5381;
		for (let i = 0; i < s.length; i++) h = (Math.imul(h, 33) + s.charCodeAt(i)) | 0;
		return (h >>> 0).toString(36);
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
		const devices = get(selectedDevices);
		if (devices.length === 0) return null;
		// A range ending within the last hour ends at the next full hour instead, so
		// block URLs stay the same for an hour and the browser cache (max-age 1 h)
		// serves them across reloads. Fixes newer than that hour show once it turns.
		const hour = 3_600_000;
		const end =
			Date.now() - t_end.getTime() < hour
				? new Date(Math.ceil(t_end.getTime() / hour) * hour)
				: t_end;
		const q = new URLSearchParams({
			device_ids: encodeDeviceRefs(devices),
			t_start: t_start.toISOString(),
			t_end: end.toISOString()
		});
		for (const k of Object.keys(HEAT_DEFAULTS) as (keyof HeatSettings)[]) q.set(k, String(s[k]));
		return q;
	}

	/** Largest tier spacing <= the zoom's stepPx raster pixels; the finest tier if none fits. */
	function pickTier(rasterMpp: number, zr: number, stepPx: number[]): Tier {
		// An emptied input is null and 0 picks nothing: either would fall to the finest tier at any zoom.
		const tuned = at(stepPx, zr);
		const step = tuned > 0 ? tuned : at(DEFAULTS.stepPx, zr);
		const fits = data.tiers
			.filter((t) => t.distanceM <= step * rasterMpp)
			.sort((a, c) => c.distanceM - a.distanceM);
		return fits[0] ?? [...data.tiers].sort((a, c) => a.distanceM - c.distanceM)[0];
	}

	/** The map's whole raster zoom: device pixels rounded, capped at Z_MAX. */
	function rasterZoom(m: maplibregl.Map): number {
		return Math.max(
			0,
			Math.min(Math.round(m.getZoom() + Math.log2(window.devicePixelRatio || 1)), Z_MAX)
		);
	}

	/** The tier the histograms of a tile of this tier are read at. */
	function histTier(tier: Tier): Tier {
		const coarsest = Math.max(...data.tiers.map((t) => t.log2M));
		return data.tiers.find((t) => t.log2M === Math.min(tier.log2M + HIST_STEPS, coarsest)) ?? tier;
	}

	/** The tier of the block at (bx, by) of zoom zr. */
	function tierAt(r: Render, zr: number, bx: number, by: number): Tier {
		const g = { zr, x0: bx * BLOCK, y0: by * BLOCK, w: BLOCK, h: BLOCK };
		return pickTier(gridMpp(g), zr, r.stepPx);
	}

	// ── Block fetches ─────────────────────────────────────────────────────────────
	const abortError = () => new DOMException('Aborted', 'AbortError');
	const isAbort = (e: unknown) => e instanceof DOMException && e.name === 'AbortError';

	/**
	 * One block's deflated counts, from the cache or fetched (shared by every tile
	 * that needs it); null off the world. With a margin the window is that many
	 * px bigger on every side: a tile's own read.
	 */
	function getBlock(
		r: Render,
		zr: number,
		tier: Tier,
		bx: number,
		by: number,
		signal: AbortSignal,
		margin = 0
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
				promise,
				resolve,
				reject
			};
			fetches.set(key, f);
			// A tile's own window (the one with a margin) is what shows: it goes ahead
			// of the colour-scale blocks, which only settle the colours.
			if (margin) fetchQueue.unshift(f);
			else fetchQueue.push(f);
			pumpFetches();
		}
		return waitFor(f, signal);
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
		while (active < CONCURRENCY && fetchQueue.length) {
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
				cachePut(f.key, buf);
				last = JSON.parse(r.headers.get('X-Heat-Stats') ?? 'null');
				lastMs = Math.round(performance.now() - t0);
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

	// ── The worker ────────────────────────────────────────────────────────────────
	type NoId<T> = T extends unknown ? Omit<T, 'id'> : never;
	type WorkerAnswer = Exclude<WorkerResult, { error: string }>;
	/** Histogram and tile jobs are independent: a few workers take them side by side. */
	const POOL = browser ? Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1)) : 1;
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

	// ── Tiles ─────────────────────────────────────────────────────────────────────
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

	/** A block's histogram of counts after the crossing cap and line width, once per block. */
	function histFor(
		r: Render,
		z: number,
		tier: Tier,
		bx: number,
		by: number,
		signal: AbortSignal
	): Promise<Uint32Array> {
		const coarse = histTier(tier);
		return memo(r.hists, blockKey(z, coarse, bx, by, r.qh), signal, async () => {
			const block = await getBlock(r, z, coarse, bx, by, signal);
			const res = await callWorker({ type: 'hist', block, width: at(r.width, z) });
			if (res.type !== 'hist') throw new Error('bad heat worker answer');
			return res.hist;
		});
	}

	/**
	 * The colormap of tile (tx, ty): a log scale up to the top processed count of
	 * the 5 x 5 blocks around it (the method's neighbourhood, a little over a
	 * screen). It depends on those blocks only, so a
	 * tile is the same whenever it is made.
	 */
	function mapFor(
		r: Render,
		z: number,
		tier: Tier,
		tx: number,
		ty: number,
		signal: AbortSignal
	): Promise<Uint16Array> {
		return memo(r.maps, `${z}/${tier.log2M}/${tx}/${ty}`, signal, async () => {
			const hists = await Promise.all(
				NEIGHBOURHOOD.map(([dx, dy]) => histFor(r, z, tier, tx + dx, ty + dy, signal))
			);
			const sum = new Array<number>(Math.max(0, ...hists.map((h) => h.length))).fill(0);
			let n = 0;
			for (const h of hists) {
				for (let i = 0; i < h.length; i++) {
					sum[i] += h[i];
					n += h[i];
				}
			}
			return entriesFromHist(sum, n);
		});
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
	 * The PNG of tile z/x/y of a render: its window with a margin (one read), and
	 * the colormaps of the 9 tiles around to blend (their 7 x 7 blocks' histograms).
	 */
	/**
	 * The PNG of tile z/x/y of a render: its window with a margin (one read), and
	 * the colormaps of the 9 tiles around to blend (their 7 x 7 blocks' histograms).
	 * A preview (&p=1) is the tile's own histogram block, a coarser tier read for the
	 * colour scale anyway, coloured by its own counts: on screen while the full tile, started
	 * here too, waits for its 49 blocks.
	 */
	async function renderTile(url: string, signal: AbortSignal): Promise<ArrayBuffer> {
		const m = /^trackheat:\/\/(\d+)\/(\d+)\/(\d+)\?r=(\w+)(&p=1)?$/.exec(url);
		if (!m) throw new Error(`bad heat tile url ${url}`);
		const [z, x, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
		const r = renders.get(m[4]);
		if (!r) throw new Error('heat render gone');
		const tier = tierAt(r, z, x, y);
		const kernel = at(r.kernel, z);
		const width = at(r.width, z);
		let res: WorkerAnswer;
		if (m[5]) {
			startAhead(url.slice(0, -4));
			const [block, hist] = await Promise.all([
				getBlock(r, z, histTier(tier), x, y, signal),
				histFor(r, z, tier, x, y, signal)
			]);
			if (signal.aborted) throw abortError();
			const own = entriesFromHist(
				Array.from(hist),
				hist.reduce((a, b) => a + b, 0)
			);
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
			tileMs = Math.round(performance.now() - t0);
			tiles++;
		}
		if (res.type !== 'tile') throw new Error('bad heat worker answer');
		return res.png ?? emptyTile();
	}

	/** Full tiles begun when their preview was asked for, by URL, taken once by the map's request. */
	const ahead = new Map<
		string,
		{ rid: string; png: Promise<ArrayBuffer>; ctrl: AbortController }
	>();
	function startAhead(url: string): void {
		if (ahead.has(url)) return;
		const ctrl = new AbortController();
		const png = renderTile(url, ctrl.signal);
		png.catch(() => {});
		ahead.set(url, { rid: /[?&]r=(\w+)/.exec(url)?.[1] ?? '', png, ctrl });
	}

	type TileJob = {
		/** The tile the job answers with: the map's request, or the one it follows. */
		url: string;
		rid: string;
		ctrl: AbortController;
		/** The map cancelled the request itself and wants no answer. */
		cancelled: boolean;
	};
	/** Tile jobs under way. */
	const tileJobs = new Set<TileJob>();

	/**
	 * The map's tile loader for trackheat://z/x/y?r=<render>. Every request the map
	 * does not cancel itself gets an answer: MapLibre holds one of its 16 image
	 * request slots until then, and with all 16 held no tile loads any more.
	 */
	function loadTile(
		params: maplibregl.RequestParameters,
		callback: maplibregl.ResponseCallback<ArrayBuffer>
	): maplibregl.Cancelable {
		const job: TileJob = {
			url: params.url,
			rid: /[?&]r=(\w+)/.exec(params.url)?.[1] ?? '',
			ctrl: new AbortController(),
			cancelled: false
		};
		tileJobs.add(job);
		const pre = ahead.get(params.url);
		ahead.delete(params.url);
		settle(job, pre?.png ?? renderTile(params.url, job.ctrl.signal), callback);
		return {
			cancel: () => {
				job.cancelled = true;
				job.ctrl.abort();
			}
		};
	}

	/**
	 * Answers the map once png settles, with the tile the source shows at that
	 * address now: a job of an older render, or a preview once the full tiles are
	 * in, follows that tile instead. The map reloads a tile without cancelling its
	 * request under way, so an old picture landing after the new one would stay.
	 */
	function settle(
		job: TileJob,
		png: Promise<ArrayBuffer>,
		callback: maplibregl.ResponseCallback<ArrayBuffer>
	): void {
		png
			.catch((e: unknown) => (e instanceof Error ? e : new Error(String(e))))
			.then((res) => {
				if (job.cancelled) return void tileJobs.delete(job);
				const want = shownUrl(job.url);
				if (want && want !== job.url) {
					job.url = want;
					job.rid = currentRid;
					startAhead(want);
					return settle(job, ahead.get(want)!.png, callback);
				}
				tileJobs.delete(job);
				if (res instanceof Error) callback(res);
				else callback(null, res, null, null);
			});
	}

	/** The source's tile URL at url's address now; null with no render shown. */
	function shownUrl(url: string): string | null {
		const a = /^trackheat:\/\/(\d+)\/(\d+)\/(\d+)/.exec(url);
		if (!a || !map || !shownTiles) return null;
		return shownTiles.replace('{z}', a[1]).replace('{x}', a[2]).replace('{y}', a[3]);
	}

	// ── Showing a render ──────────────────────────────────────────────────────────
	let currentRid = '';
	/** The source's tile URL template now: the shown render's previews or full tiles. */
	let shownTiles = '';
	/** The handler that switches the source from previews to full tiles, for the render shown. */
	let fullAfterPreview: (e: maplibregl.MapSourceDataEvent) => void = () => {};

	function removeSource(): void {
		shownTiles = '';
		if (map?.getLayer(SRC)) map.removeLayer(SRC);
		if (map?.getSource(SRC)) map.removeSource(SRC);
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
		const m = map;
		if (!m) return;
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
		m.addLayer({
			id: SRC,
			type: 'raster',
			source: SRC,
			// No fade: MapLibre starts a tile's fade from transparent on every load, a
			// reload in place too, and when a zoom-out swaps child tiles for their parent,
			// so any fade blinked tiles that were already drawn.
			paint: { 'raster-fade-duration': 0, 'raster-resampling': 'linear' }
		});
	}

	let timer: ReturnType<typeof setTimeout> | null = null;
	/**
	 * Changes wait 250 ms so a dragged slider makes one render, not one per step;
	 * the first render does not wait, nothing is on screen to keep. Arguments are
	 * the reactive dependencies only.
	 */
	function scheduleRender(..._deps: unknown[]): void {
		if (timer) clearTimeout(timer);
		timer = null;
		if (!map?.getSource(SRC)) applyRender();
		else timer = setTimeout(applyRender, 250);
	}

	function applyRender(): void {
		if (!map) return;
		const q = baseQuery();
		if (!q) {
			currentRid = '';
			removeSource();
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
			hists: new Map(),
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
	let mapZoom: number | null = null;
	/** The raster zoom on screen, for the table's current row. */
	let rz: number | null = null;
	const onMove = () => {
		if (!map) return;
		mapZoom = map.getZoom();
		rz = rasterZoom(map);
	};

	function onMapReady(m: maplibregl.Map): () => void {
		const ready = () => {
			map = m;
			onMove();
			workers = Array.from({ length: POOL }, () => {
				const w = new Worker(
					new URL('../../../../lib/utils/heatPaint.worker.ts', import.meta.url),
					{
						type: 'module'
					}
				);
				w.onmessage = onWorkerMessage;
				w.onerror = (ev) => failWorker(ev.message);
				return { w, busy: 0 };
			});
			m.addLayer({
				id: DIM,
				type: 'background',
				paint: dimPaint as maplibregl.BackgroundLayerSpecification['paint']
			});
			maplibregl.addProtocol(PROTOCOL, loadTile);
			m.on('move', onMove);
			scheduleRender();
		};
		if (m.isStyleLoaded()) ready();
		else m.once('style.load', ready);
		return () => {
			m.off('style.load', ready);
			m.off('move', onMove);
			if (timer) clearTimeout(timer);
			maplibregl.removeProtocol(PROTOCOL);
			for (const f of fetches.values()) f.ctrl.abort();
			fetches.clear();
			fetchQueue = [];
			active = 0;
			failWorker('heat worker stopped');
			for (const { w } of workers) w.terminate();
			workers = [];
			for (const job of tileJobs) job.ctrl.abort();
			map = null;
			currentRid = '';
			shownTiles = '';
		};
	}

	$: if (map)
		scheduleRender(
			$selectedDevices,
			t_start,
			t_end,
			s.stepPx,
			s.kernel,
			s.width,
			s.ramp,
			...(Object.keys(HEAT_DEFAULTS) as (keyof HeatSettings)[]).map((k) => s[k])
		);
	$: if (map?.getLayer(DIM)) {
		for (const [k, v] of Object.entries(dimPaint)) map.setPaintProperty(DIM, k, v);
	}
</script>

<svelte:head>
	<title>KalaMaps - Statistics · Heatmap</title>
</svelte:head>

<MapWorkspace
	devices={visibleDevices}
	buildings3d={false}
	serverNames={data.serverNames ?? {}}
	prefs={data.user?.prefs ?? USER_PREFS_DEFAULTS}
	{disabledCount}
	bind:t_start
	bind:t_end
	{initialViewState}
	mapBackground={dimBackdrop}
	layers={{
		tracks: 'off',
		live: false,
		pointRoute: false,
		plannedRoute: false,
		prediction: false
	}}
	statsMenuHref={TOOL.href}
	bind:statsMenuOpen={menuOpen}
	filters={controlPanel}
	statsPanel={controlPanel}
	{filterSummary}
	bind:filtersOpen
	onmapready={onMapReady}
/>

{#snippet filterSummary()}
	{`${$selectedDevices.length} device${$selectedDevices.length === 1 ? '' : 's'} · ${dayLabel(t_start)} – ${dayLabel(t_end)}`}
{/snippet}

{#snippet slider(
	label: string,
	key: keyof HeatSettings | 'dim',
	min: number,
	max: number,
	step: number
)}
	<label>
		<span>{label}</span>
		<input type="range" {min} {max} {step} bind:value={s[key]} />
		<b>{s[key]}</b>
	</label>
{/snippet}

{#snippet controlPanel()}
	<StatsPanel>
		<div class="heat-head">
			<span class="fhint">Tick devices: heat is how many of your tracks cross each pixel.</span>
		</div>
		<DevicePanel
			devices={visibleDevices}
			serverNames={data.serverNames ?? {}}
			prefs={data.user?.prefs ?? USER_PREFS_DEFAULTS}
			{disabledCount}
			colorDots
			searchable
			on:setAll={(e) => selectedDevices.setAll(e.detail)}
			on:setNone={() => selectedDevices.clear()}
		/>
		<TrackRange bind:t_start bind:t_end />
		<!-- Every line here keeps its height: the device list above takes the free
		     height, so a line coming, going or wrapping moved the whole panel. -->
		<!-- The POC tuning/debug panel (filter, raster, per-zoom table, loading-queue
		     + timing stats) is kept for `vite dev` only and stripped from production. -->
		{#if import.meta.env.DEV}
			<div class="lh">
				<div class="status-row" class:idle={tally.loading + tally.queued === 0}>
					<span class="status-text">Loading {tally.loading + tally.queued} blocks</span>
				</div>
				<div class="lh-title">Filter</div>
				{@render slider('gap s', 'maxGapS', 5, 600, 5)}
				{@render slider('max km/h', 'maxKmh', 20, 1000, 10)}
				{@render slider('max step x', 'stepX', 1, 20, 1)}
				{@render slider('stop m/s', 'stopMs', 0, 3, 0.1)}
				{@render slider('stop win s', 'stopWinS', 10, 600, 10)}
				{@render slider('stop r m', 'stopR', 0, 200, 5)}
				<div class="lh-title">Raster</div>
				{@render slider('jitter m', 'jitterM', 0, 10, 0.5)}
				<label>
					<span>ramp</span>
					<select bind:value={s.ramp}>
						{#each RAMPS as r (r)}
							<option value={r}>{r}</option>
						{/each}
					</select>
					<b></b>
				</label>
				{@render slider('dim', 'dim', 0, 1, 0.05)}
				<div class="lh-title">
					Per raster zoom (on screen: z{rz ?? '–'}{mapZoom === null
						? ''
						: ` · map zoom ${mapZoom.toFixed(2)}`})
				</div>
				<div class="zt">
					<span class="zt-h">z</span>
					<span class="zt-h" title="Target fix spacing on the raster; picks the tier">step px</span>
					<span class="zt-h" title="Box-blur radius">kernel px</span>
					<span class="zt-h" title="A line is 2 x this + 1 px wide">half-width px</span>
					{#each ANCHORS as zr, i (zr)}
						<span class="zt-z" class:cur={rz === zr}>{zr}</span>
						<input type="number" min="0.1" max="16" step="0.1" bind:value={s.stepPx[i]} />
						<input type="number" min="0" max="20" step="0.1" bind:value={s.kernel[i]} />
						<input type="number" min="0" max="16" step="0.1" bind:value={s.width[i]} />
					{/each}
				</div>
				<div class="lh-actions">
					<button onclick={() => navigator.clipboard.writeText(JSON.stringify(s))}
						>Copy values</button
					>
					<button onclick={() => (s = structuredClone(DEFAULTS))}>Reset</button>
				</div>
				<div class="lh-stat">
					{tally.cached} blocks cached ({tally.mb} MB) · {tally.loading} loading · {tally.queued} queued
				</div>
				<div class="lh-stat">{tiles} tiles, last {tileMs} ms</div>
				<div class="lh-stat">
					last block {last
						? `${lastMs} ms (db ${last.dbMs} · decode ${last.decodeMs} · raster ${last.rasterMs})`
						: '–'}
				</div>
				<div class="lh-stat">
					{last ? `${last.rows.toLocaleString()} rows · margin ${last.marginPx} px` : '–'}
				</div>
			</div>
		{/if}
	</StatsPanel>
{/snippet}

<style>
	.heat-head {
		padding: 14px;
	}
	.heat-head .fhint {
		padding: 0;
	}
	@media (max-width: 1023px) {
		.heat-head {
			padding: 0 0 10px;
		}
	}
	.lh {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 10px 14px;
		border-top: 1px solid #525252;
		color: #ddd;
		font-size: 12px;
	}
	.lh-title {
		color: #999;
		font-size: 11px;
		text-transform: uppercase;
		letter-spacing: 0.04em;
	}
	label {
		display: grid;
		grid-template-columns: 70px 1fr 48px;
		align-items: center;
		gap: 8px;
	}
	b {
		color: #fff;
		font-weight: 600;
		text-align: right;
		font-variant-numeric: tabular-nums;
	}
	.zt {
		display: grid;
		grid-template-columns: 28px repeat(3, 1fr);
		gap: 2px 6px;
		align-items: center;
		font-variant-numeric: tabular-nums;
	}
	.zt-h {
		color: #999;
		font-size: 11px;
	}
	.zt-z {
		color: #999;
		text-align: right;
	}
	.zt-z.cur {
		color: #fff;
		font-weight: 600;
	}
	.zt input {
		width: 100%;
		min-width: 0;
		padding: 1px 4px;
		background: #1f1f1f;
		border: 1px solid #525252;
		border-radius: 3px;
		color: #fff;
		font-size: 12px;
	}
	.lh-actions {
		display: flex;
		gap: 6px;
		margin-top: 4px;
	}
	.lh-actions button {
		flex: 1 1 0;
		padding: 4px 6px;
		background: transparent;
		border: 1px solid #737373;
		border-radius: 4px;
		color: #fff;
		font-size: 12px;
		cursor: pointer;
	}
	.status-row {
		display: flex;
		align-items: center;
		gap: 8px;
		font-size: 12px;
		color: #aaa;
	}
	.status-row.idle {
		visibility: hidden;
	}
	.lh-stat {
		color: #aaa;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
</style>
