<script lang="ts">
	/**
	 * A track heatmap over one person's tracks. /api/heat filters and
	 * rasterizes the view's window of the global pixel grid (lib/utils/heatGrid.ts)
	 * into line counts; this page blurs, normalizes and colours them
	 * (lib/utils/heatColor.ts) and places the image on that window.
	 */
	import { onMount } from 'svelte';
	import { get } from 'svelte/store';
	import { browser } from '$app/environment';
	import { page } from '$app/stores';
	import { formatPeriod, parsePeriod, urlSlice } from '$lib/utils/urlState';
	import type maplibregl from 'maplibre-gl';
	import MapWorkspace from '$lib/components/map/MapWorkspace.svelte';
	import { FOG_DEFAULTS, veilBackdrop, veilPaint } from '$lib/utils/fogLayer';
	import DevicePanel from '$lib/components/map/DevicePanel.svelte';
	import StatsPanel from '$lib/components/stats/StatsPanel.svelte';
	import TrackRange from '$lib/components/stats/TrackRange.svelte';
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
	import {
		HEAT_DEFAULTS,
		Z_MAX,
		gridCorners,
		gridFromCorners,
		gridMpp,
		worldPx,
		type HeatGrid,
		type HeatSettings
	} from '$lib/utils/heatGrid';
	import { RAMPS, type Ramp } from '$lib/utils/heatColor';
	import type { PaintRequest, PaintResult } from '$lib/utils/heatPaint.worker';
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
	let t_start: Date = linkedPeriod?.[0] ?? new Date(2017, 0, 1);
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
		// Blur 1 px: half up to z6, full from z9, then doubling per zoom above z18 like the line width.
		kernel: ANCHORS.map(
			(zr) =>
				Math.round(100 * Math.min(1, 0.5 + Math.max(0, zr - 6) / 6) * 2 ** Math.max(0, zr - 18)) /
				100
		),
		// Above raster zoom 18 the width doubles per zoom, a fixed ground width (~0.6 m at lat 47).
		width: ANCHORS.map((zr) => 2 ** Math.max(0, zr - 18)),
		ramp: 'hot',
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
	let s: Settings = browser ? loadTuning() : structuredClone(DEFAULTS);
	$: if (browser) localStorage.setItem(TUNING_KEY, JSON.stringify(s));
	/**
	 * The dim is the fog page's veil at s.dim, from the same helpers: the layer
	 * paint, and the map container's background, which shows through the
	 * transparent canvas until the style draws (the white flash, 9610d71).
	 */
	$: dimPaint = veilPaint({ ...FOG_DEFAULTS, veil: s.dim });
	$: dimBackdrop = veilBackdrop({ ...FOG_DEFAULTS, veil: s.dim });

	// ── Blocks, cache and paint ──────────────────────────────────────────────────
	interface ServerStats {
		rows: number;
		marginPx: number;
		dbMs: number;
		decodeMs: number;
		rasterMs: number;
	}
	type Tier = PageData['tiers'][number];
	const SRC = 'trackheat';
	const DIM = 'trackheat-dim';
	/**
	 * Block edge in raster pixels. Blocks sit on the global grid at whole raster
	 * zooms, so a pan reuses them from the cache. 512 was the cheapest block
	 * measured uncached (+20% wall at the hot spot against one window per view).
	 */
	const BLOCK = 512;
	/** Blocks prefetched around the visible ones. */
	const RING = 1;
	/** The preview tier is this many tiers coarser: 1/16 the fixes. */
	const PREVIEW_STEPS = 4;
	/** A browser's connections per host. */
	const CONCURRENCY = 6;
	/**
	 * Bytes of deflated blocks kept. A 512 px block is 11-60 KB deflated (512 KB
	 * raw), so this holds a few thousand: every area and zoom looked at in a
	 * session. A coarse block is dropped once its full block lands.
	 */
	const CACHE_BYTES = 96 * 1024 * 1024;
	/** Paint what is there if the visible blocks' coarse set is not complete by then. */
	const PARTIAL_PAINT_MS = 1000;
	/**
	 * The composite covers the ring too, so a pan reveals heat already drawn;
	 * past this many pixels (dpr 2, or a wide screen) it falls back to the view's
	 * blocks. 5 x 5 blocks of 512 = 6.55 MP paint in ~0.4 s.
	 */
	const MAX_COMPOSITE_PX = 8_000_000;
	/** Planning while a pan is still under way, so blocks past the ring start loading. */
	const MOVE_PLAN_MS = 300;
	/** During a pan, a composite at most this often. */
	const MOVE_PAINT_MS = 400;

	interface Plan {
		g: HeatGrid;
		/** The visible and ring blocks' window, what the composite covers. */
		all: HeatGrid;
		final: Tier;
		preview: Tier;
		visible: [number, number][];
		ring: [number, number][];
	}
	interface Job {
		key: string;
		/** The query hash the block belongs to. */
		qh: string;
		zr: number;
		tier: Tier;
		bx: number;
		by: number;
		/** A coarse first-impression block: kept in `previews`, never cached. */
		preview: boolean;
	}
	let map: maplibregl.Map | null = null;
	let canvas: HTMLCanvasElement | null = null;
	let plan: Plan | null = null;
	/**
	 * Deflated line counts per block, keyed by query hash, zoom, tier and block;
	 * Map order is least recently used first. Not cleared when devices or range
	 * change, so switching back finds them.
	 */
	const cache = new Map<string, ArrayBuffer>();
	let cacheBytes = 0;
	/** Coarse blocks for the first impression: dropped when the full block lands or the view leaves them. */
	const previews = new Map<string, ArrayBuffer>();
	/** The current query's hash. */
	let qh = '';
	const inflight = new Map<string, AbortController>();
	let queue: Job[] = [];
	let tally = { cached: 0, mb: 0, loading: 0, queued: 0 };
	let last: ServerStats | null = null;
	let lastMs = 0;
	let paintMs = 0;
	let hot = { pixels: 0, maxCount: 0 };
	let progress: { done: number; total: number } | null = null;

	function count(): void {
		tally = {
			cached: cache.size,
			mb: Math.round(cacheBytes / 1048576),
			loading: inflight.size,
			queued: queue.length
		};
	}

	function blockKey(zr: number, tier: Tier, bx: number, by: number, hash = qh): string {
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

	function abortAll(): void {
		for (const c of inflight.values()) c.abort();
		inflight.clear();
		queue = [];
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
	function pickTier(rasterMpp: number, zr: number): Tier {
		// An emptied input is null and 0 picks nothing: either would fall to the finest tier at any zoom.
		const tuned = at(s.stepPx, zr);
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

	/** The window a composite covers: the view and its ring, or the view alone when that is too big. */
	function compositeGrid(p: Plan): HeatGrid {
		return p.all.w * p.all.h <= MAX_COMPOSITE_PX ? p.all : p.g;
	}

	function sameGrid(a: HeatGrid | null, b: HeatGrid): boolean {
		return !!a && a.zr === b.zr && a.x0 === b.x0 && a.y0 === b.y0 && a.w === b.w && a.h === b.h;
	}

	/** The view on the global grid at a whole raster zoom. */
	function makePlan(m: maplibregl.Map): Plan {
		const c = m.getCanvas();
		const corners = [
			[0, 0],
			[c.clientWidth, 0],
			[c.clientWidth, c.clientHeight],
			[0, c.clientHeight]
		].map(([x, y]) => {
			const ll = m.unproject([x, y]);
			return [ll.lng, ll.lat] as [number, number];
		});
		const zr = rasterZoom(m);
		const g = gridFromCorners(corners, zr);
		const final = pickTier(gridMpp(g), zr);
		const coarsest = Math.max(...data.tiers.map((t) => t.log2M));
		const preview =
			data.tiers.find((t) => t.log2M === Math.min(final.log2M + PREVIEW_STEPS, coarsest)) ?? final;
		const n = worldPx(zr) / BLOCK;
		const bx0 = Math.floor(g.x0 / BLOCK);
		const bx1 = Math.floor((g.x0 + g.w - 1) / BLOCK);
		const by0 = Math.floor(g.y0 / BLOCK);
		const by1 = Math.floor((g.y0 + g.h - 1) / BLOCK);
		const visible: [number, number][] = [];
		const ring: [number, number][] = [];
		for (let by = by0 - RING; by <= by1 + RING; by++) {
			for (let bx = bx0 - RING; bx <= bx1 + RING; bx++) {
				if (bx < 0 || by < 0 || bx >= n || by >= n) continue;
				(bx >= bx0 && bx <= bx1 && by >= by0 && by <= by1 ? visible : ring).push([bx, by]);
			}
		}
		// Nearest to the view's centre first.
		const cx = (g.x0 + g.w / 2) / BLOCK - 0.5;
		const cy = (g.y0 + g.h / 2) / BLOCK - 0.5;
		const near = (a: [number, number], b: [number, number]) =>
			Math.hypot(a[0] - cx, a[1] - cy) - Math.hypot(b[0] - cx, b[1] - cy);
		const bxa = Math.max(0, bx0 - RING);
		const bya = Math.max(0, by0 - RING);
		const all: HeatGrid = {
			zr,
			x0: bxa * BLOCK,
			y0: bya * BLOCK,
			w: (Math.min(n - 1, bx1 + RING) - bxa + 1) * BLOCK,
			h: (Math.min(n - 1, by1 + RING) - bya + 1) * BLOCK
		};
		return { g, all, final, preview, visible: visible.sort(near), ring: ring.sort(near) };
	}

	/**
	 * Full-tier blocks one zoom out (the view and its ring) or one zoom in (the
	 * view's central half, what a one-step zoom-in shows), lowest priority.
	 */
	function zoomJobs(
		p: Plan,
		dz: -1 | 1,
		jobs: (zr: number, tier: Tier, list: [number, number][]) => Job[]
	): Job[] {
		const zr = p.g.zr + dz;
		if (zr < 0 || zr > Z_MAX) return [];
		const k = 2 ** dz;
		const cx = (p.g.x0 + p.g.w / 2) * k;
		const cy = (p.g.y0 + p.g.h / 2) * k;
		// Zoom out: the view shrinks to half, plus one ring block. Zoom in: the central half at twice the pixels = one view.
		const w = dz < 0 ? p.g.w * k + 2 * BLOCK : p.g.w;
		const h = dz < 0 ? p.g.h * k + 2 * BLOCK : p.g.h;
		const n = worldPx(zr) / BLOCK;
		const list: [number, number][] = [];
		for (
			let by = Math.floor((cy - h / 2) / BLOCK);
			by <= Math.floor((cy + h / 2 - 1) / BLOCK);
			by++
		) {
			for (
				let bx = Math.floor((cx - w / 2) / BLOCK);
				bx <= Math.floor((cx + w / 2 - 1) / BLOCK);
				bx++
			) {
				if (bx >= 0 && by >= 0 && bx < n && by < n) list.push([bx, by]);
			}
		}
		// Metres per pixel halve per zoom step in.
		const tier = pickTier(gridMpp(p.g) / k, zr);
		return jobs(zr, tier, list);
	}

	/**
	 * Coarse then full for the visible blocks, then the same for the ring; what
	 * the new view does not need (a pan the other way, another zoom) is cancelled.
	 */
	function refresh(paintNow = true): void {
		if (!map) return;
		const q = baseQuery();
		if (!q) {
			abortAll();
			plan = null;
			progress = null;
			last = null;
			clearCanvas();
			count();
			return;
		}
		const hash = hashQuery(q.toString());
		if (hash !== qh) {
			abortAll();
			qh = hash;
		}
		const p = (plan = makePlan(map));
		const jobs = (zr: number, tier: Tier, list: [number, number][], preview = false): Job[] =>
			list.map(([bx, by]) => ({ key: blockKey(zr, tier, bx, by), qh, zr, tier, bx, by, preview }));
		// No coarse block where the full one is cached (precached zooms, a pan back), and none
		// where both tiers are the same: its key would be the full block's.
		const coarse = (list: [number, number][]) =>
			p.preview.log2M === p.final.log2M
				? []
				: list.filter(([bx, by]) => !cache.has(blockKey(p.g.zr, p.final, bx, by)));
		const order = [
			...jobs(p.g.zr, p.preview, coarse(p.visible), true),
			...jobs(p.g.zr, p.final, p.visible),
			...jobs(p.g.zr, p.preview, coarse(p.ring), true),
			...jobs(p.g.zr, p.final, p.ring),
			// One zoom out (view and ring) and one in (the centre a zoom-in shows), full tier only.
			...zoomJobs(p, -1, jobs),
			...zoomJobs(p, 1, jobs)
		];
		const wanted = new Set(order.map((j) => j.key));
		for (const k of previews.keys()) if (!wanted.has(k)) previews.delete(k);
		for (const [key, c] of inflight) {
			if (!wanted.has(key)) {
				c.abort();
				inflight.delete(key);
			}
		}
		const seen = new Set<string>();
		queue = order.filter((j) => {
			if (seen.has(j.key) || cache.has(j.key) || previews.has(j.key) || inflight.has(j.key))
				return false;
			seen.add(j.key);
			return true;
		});
		pump();
		paintedStage = 0;
		if (partialTimer) clearTimeout(partialTimer);
		if (paintNow) {
			partialTimer = setTimeout(() => {
				if (paintedStage === 0) paint();
			}, PARTIAL_PAINT_MS);
			stagePaint();
		} else if (!sameGrid(paintGrid, compositeGrid(p))) {
			// Mid-move, a new zoom or block window is painted from the cache at once:
			// no block lands for it when the zoom prefetch already holds it.
			stagePaint();
		}
	}

	/** 0 nothing, 1 every visible block at least coarse, 2 all visible full, 3 the ring full too. */
	let paintedStage = 0;
	let partialTimer: ReturnType<typeof setTimeout> | null = null;

	/**
	 * One paint per stage reached, not one per landing block: each composite
	 * re-normalizes, and painting per block shifted the colours with every block.
	 */
	function stagePaint(): void {
		const p = plan;
		if (!p) return;
		const has = (t: Tier, [bx, by]: [number, number]) => {
			const k = blockKey(p.g.zr, t, bx, by);
			return cache.has(k) || previews.has(k);
		};
		const coarse = p.visible.every((b) => has(p.final, b) || has(p.preview, b));
		const full = p.visible.every((b) => has(p.final, b));
		const stage = full ? (p.ring.every((b) => has(p.final, b)) ? 3 : 2) : coarse ? 1 : 0;
		if (stage > paintedStage && paint()) paintedStage = stage;
	}

	function pump(): void {
		const q = baseQuery();
		while (q && inflight.size < CONCURRENCY && queue.length) {
			const j = queue.shift()!;
			if (cache.has(j.key) || previews.has(j.key) || inflight.has(j.key)) continue;
			const ctrl = new AbortController();
			inflight.set(j.key, ctrl);
			const bq = new URLSearchParams(q);
			bq.set('zr', String(j.zr));
			bq.set('x0', String(j.bx * BLOCK));
			bq.set('y0', String(j.by * BLOCK));
			bq.set('w', String(BLOCK));
			bq.set('h', String(BLOCK));
			bq.set('tier', String(j.tier.log2M));
			const t0 = performance.now();
			fetch(`/api/heat?${bq}`, { credentials: 'include', signal: ctrl.signal })
				.then(async (r) => {
					if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
					// Deflated, no Content-Encoding: cached as it came, inflated in the worker.
					const buf = await r.arrayBuffer();
					if (ctrl.signal.aborted) return;
					// A full block is kept even if the query moved on: it is valid for its own query hash.
					if (j.preview) previews.set(j.key, buf);
					else cachePut(j.key, buf);
					const p = plan;
					if (
						p &&
						j.zr === p.g.zr &&
						j.tier.log2M === p.final.log2M &&
						p.preview.log2M !== p.final.log2M
					) {
						previews.delete(blockKey(j.zr, p.preview, j.bx, j.by, j.qh));
					}
					last = JSON.parse(r.headers.get('X-Heat-Stats') ?? 'null');
					lastMs = Math.round(performance.now() - t0);
					stagePaint();
				})
				.catch((e) => {
					if (!(e instanceof DOMException && e.name === 'AbortError'))
						console.error('trackheat', e);
				})
				.finally(() => {
					if (inflight.get(j.key) === ctrl) inflight.delete(j.key);
					pump();
					count();
				});
		}
		count();
	}

	/**
	 * The empty canvas's size. A canvas source's texture takes its min filter at
	 * its first bind, LINEAR_MIPMAP_NEAREST if the size then is a square power of
	 * two (1 x 1 is), and Texture.bind never resets it; the composite later grew
	 * to an un-mipmapped 2560 x 2048 and sampled as opaque black. 2 x 1 is not
	 * square, so the filter stays LINEAR (maplibre-gl 3.6.2 Texture.bind).
	 */
	const NOT_POT: [number, number] = [2, 1];

	/** Uploads the canvas once: pause() runs prepare() while the source is playing. */
	function upload(
		coordinates: [[number, number], [number, number], [number, number], [number, number]]
	): void {
		const src = map?.getSource(SRC) as maplibregl.CanvasSource | undefined;
		if (!src) return;
		src.setCoordinates(coordinates);
		src.play();
		src.pause();
	}

	function clearCanvas(): void {
		if (!map || !canvas) return;
		canvas.width = NOT_POT[0];
		canvas.height = NOT_POT[1];
		canvas.getContext('2d')!.clearRect(0, 0, NOT_POT[0], NOT_POT[1]);
		const b = map.getBounds();
		upload([
			[b.getWest(), b.getNorth()],
			[b.getEast(), b.getNorth()],
			[b.getEast(), b.getSouth()],
			[b.getWest(), b.getSouth()]
		]);
	}

	let worker: Worker | null = null;
	let paintSeq = 0;
	let painting = false;
	/** A paint was asked for while one ran, or while the map moved. */
	let paintAgain = false;
	let paintStart = 0;
	/** Composites shown since the page loaded. */
	let paints = 0;

	/**
	 * The visible and ring blocks from the cache, full tier where present and
	 * coarse elsewhere, blurred, normalized and coloured as one in the worker,
	 * so block edges do not show and a pan reveals heat already drawn. During a
	 * pan, at most one composite per MOVE_PAINT_MS. Returns whether a composite
	 * was started or queued. Arguments are the reactive dependencies.
	 */
	function paint(..._deps: unknown[]): boolean {
		const p = plan;
		if (!map || !canvas || !worker || !p) return false;
		if (painting) {
			paintAgain = true;
			return true;
		}
		const wait = MOVE_PAINT_MS - (performance.now() - paintStart);
		if (map.isMoving() && wait > 0) {
			if (!moveTimer) {
				moveTimer = setTimeout(() => {
					moveTimer = null;
					paint();
				}, wait);
			}
			return true;
		}
		const g = compositeGrid(p);
		const blocks: PaintRequest['blocks'] = [];
		let finals = 0;
		for (const [bx, by] of [...p.visible, ...p.ring]) {
			const ox = bx * BLOCK - g.x0;
			const oy = by * BLOCK - g.y0;
			if (ox >= g.w || oy >= g.h || ox + BLOCK <= 0 || oy + BLOCK <= 0) continue;
			const full = cacheGet(blockKey(g.zr, p.final, bx, by));
			const data = full ?? previews.get(blockKey(g.zr, p.preview, bx, by));
			if (!data) continue;
			if (full && p.visible.some(([x, y]) => x === bx && y === by)) finals++;
			blocks.push({ ox, oy, data });
		}
		progress = finals < p.visible.length ? { done: finals, total: p.visible.length } : null;
		// Nothing for this view yet: the last image stays, stretched, until a block lands.
		if (!blocks.length) return false;
		painting = true;
		paintAgain = false;
		paintStart = performance.now();
		const req: PaintRequest = {
			id: ++paintSeq,
			w: g.w,
			h: g.h,
			block: BLOCK,
			blocks,
			kernel: at(s.kernel, g.zr),
			width: at(s.width, g.zr),
			ramp: s.ramp,
			// Colours from what is on screen: ring blocks landing do not shift them.
			cdf: { x0: p.g.x0 - g.x0, y0: p.g.y0 - g.y0, w: p.g.w, h: p.g.h }
		};
		paintGrid = g;
		// Blocks are copied, not transferred: the cache keeps them.
		worker.postMessage(req);
		return true;
	}

	let moveTimer: ReturnType<typeof setTimeout> | null = null;

	let paintGrid: HeatGrid | null = null;

	function onPainted(e: MessageEvent<PaintResult>): void {
		painting = false;
		const g = paintGrid;
		if (map && canvas && g && e.data.id === paintSeq) {
			hot = { pixels: e.data.pixels, maxCount: e.data.maxCount };
			canvas.width = g.w;
			canvas.height = g.h;
			canvas.getContext('2d')!.drawImage(e.data.bitmap, 0, 0);
			e.data.bitmap.close();
			upload(gridCorners(g));
			paintMs = Math.round(performance.now() - paintStart);
			paints++;
		}
		if (paintAgain) paint();
	}

	let timer: ReturnType<typeof setTimeout> | null = null;
	/** Arguments are the reactive dependencies only. */
	function schedule(..._deps: unknown[]): void {
		if (timer) clearTimeout(timer);
		timer = setTimeout(refresh, 250);
	}
	// The refresh it schedules paints by stage, including a paint held during the move.
	const onMoveEnd = () => {
		if (map) mapZoom = map.getZoom();
		schedule();
	};
	let movePlan: ReturnType<typeof setTimeout> | null = null;
	/** The map's own zoom, shown next to the raster zoom it rounds to. */
	let mapZoom: number | null = null;
	const onMove = () => {
		if (map) mapZoom = map.getZoom();
		// A raster zoom change is planned on the move event that crosses it, not up to MOVE_PLAN_MS later.
		if (map && plan && rasterZoom(map) !== plan.g.zr) {
			if (movePlan) clearTimeout(movePlan);
			movePlan = null;
			refresh(false);
			return;
		}
		if (!movePlan) {
			movePlan = setTimeout(() => {
				movePlan = null;
				refresh(false);
			}, MOVE_PLAN_MS);
		}
	};

	function onMapReady(m: maplibregl.Map): () => void {
		const ready = () => {
			map = m;
			mapZoom = m.getZoom();
			canvas = document.createElement('canvas');
			worker = new Worker(new URL('../../../../lib/utils/heatPaint.worker.ts', import.meta.url), {
				type: 'module'
			});
			worker.onmessage = onPainted;
			m.addLayer({
				id: DIM,
				type: 'background',
				paint: dimPaint as maplibregl.BackgroundLayerSpecification['paint']
			});
			canvas.width = NOT_POT[0];
			canvas.height = NOT_POT[1];
			const b = m.getBounds();
			const spec: maplibregl.CanvasSourceSpecification = {
				type: 'canvas',
				canvas,
				animate: false,
				coordinates: [
					[b.getWest(), b.getNorth()],
					[b.getEast(), b.getNorth()],
					[b.getEast(), b.getSouth()],
					[b.getWest(), b.getSouth()]
				]
			};
			// Map.addSource is typed for style sources only; the source factory takes
			// canvas specs too (maplibre-gl.d.ts, SourceClass: SourceSpecification | CanvasSourceSpecification).
			m.addSource(SRC, spec as unknown as maplibregl.SourceSpecification);
			m.addLayer({
				id: SRC,
				type: 'raster',
				source: SRC,
				paint: { 'raster-fade-duration': 0, 'raster-resampling': 'linear' }
			});
			m.on('moveend', onMoveEnd);
			m.on('move', onMove);
			schedule();
		};
		if (m.isStyleLoaded()) ready();
		else m.once('style.load', ready);
		return () => {
			m.off('style.load', ready);
			m.off('moveend', onMoveEnd);
			m.off('move', onMove);
			if (timer) clearTimeout(timer);
			if (movePlan) clearTimeout(movePlan);
			if (partialTimer) clearTimeout(partialTimer);
			if (moveTimer) clearTimeout(moveTimer);
			abortAll();
			worker?.terminate();
			worker = null;
			map = null;
			canvas = null;
		};
	}

	$: if (map)
		schedule(
			$selectedDevices,
			t_start,
			t_end,
			s.stepPx,
			...(Object.keys(HEAT_DEFAULTS) as (keyof HeatSettings)[]).map((k) => s[k])
		);
	$: if (map) paint(s.kernel, s.width, s.ramp);
	$: if (map?.getLayer(DIM)) {
		for (const [k, v] of Object.entries(dimPaint)) map.setPaintProperty(DIM, k, v);
	}
</script>

<MapWorkspace
	devices={visibleDevices}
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
		<div class="lh">
			{#if progress}
				<div class="status-row">
					<span class="status-text">Loading {progress.done} of {progress.total}</span>
					<div class="bar">
						<div class="bar-fill" style:width="{(100 * progress.done) / progress.total}%"></div>
					</div>
				</div>
			{/if}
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
				Per raster zoom (on screen: z{plan?.g.zr ?? '–'}{mapZoom === null
					? ''
					: ` · map zoom ${mapZoom.toFixed(2)}`})
			</div>
			<div class="zt">
				<span class="zt-h">z</span>
				<span class="zt-h" title="Target fix spacing on the raster; picks the tier">step px</span>
				<span class="zt-h" title="Box-blur radius">kernel px</span>
				<span class="zt-h" title="A line is 2 x this + 1 px wide">half-width px</span>
				{#each ANCHORS as zr, i (zr)}
					<span class="zt-z" class:cur={plan?.g.zr === zr}>{zr}</span>
					<input type="number" min="0.1" max="16" step="0.1" bind:value={s.stepPx[i]} />
					<input type="number" min="0" max="20" step="0.1" bind:value={s.kernel[i]} />
					<input type="number" min="0" max="16" step="0.1" bind:value={s.width[i]} />
				{/each}
			</div>
			<div class="lh-actions">
				<button onclick={() => navigator.clipboard.writeText(JSON.stringify(s))}>Copy values</button
				>
				<button onclick={() => (s = structuredClone(DEFAULTS))}>Reset</button>
			</div>
			{#if plan}
				<div class="lh-stat">
					{plan.visible.length} blocks in view · {tally.cached} cached ({tally.mb} MB) · {tally.loading}
					loading ·
					{tally.queued} queued · tier {plan.final.distanceM} m, preview {plan.preview.distanceM} m ·
					raster {gridMpp(plan.g).toFixed(2)} m/px
				</div>
			{/if}
			{#if last}
				<div class="lh-stat">
					last block {lastMs} ms (db {last.dbMs} · decode {last.decodeMs} · raster {last.rasterMs})
					·
					{last.rows.toLocaleString()} rows · margin {last.marginPx} px · paint {paintMs} ms ({paints}
					so far) · max
					{hot.maxCount.toFixed(1)} lines/px
				</div>
			{/if}
		</div>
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
	.bar {
		flex: 1 1 auto;
		height: 6px;
		min-width: 120px;
		background: #2a2a2a;
		border-radius: 3px;
		overflow: hidden;
	}
	.bar-fill {
		height: 100%;
		background: #4a90e2;
		transition: width 0.2s;
	}
	.lh-stat {
		color: #aaa;
		font-variant-numeric: tabular-nums;
	}
</style>
