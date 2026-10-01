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
	import { RAMPS, boxBlur, colorize, type Ramp } from '$lib/utils/heatColor';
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
		/** Target fix spacing on the raster, px (default ~4 at z16); picks the tier. */
		stepPx: number;
		/** Box-blur radius on the count raster, px (default: 0). */
		kernel: number;
		ramp: Ramp;
		/** Darkening over the basemap, 0..1. */
		dim: number;
	};
	const DEFAULTS: Settings = { ...HEAT_DEFAULTS, stepPx: 4, kernel: 0, ramp: 'hot', dim: 0.75 };
	const TUNING_KEY = 'km_trackheat_tuning';
	function loadTuning(): Settings {
		try {
			const saved = JSON.parse(localStorage.getItem(TUNING_KEY) ?? 'null');
			const s = saved ? { ...DEFAULTS, ...saved } : { ...DEFAULTS };
			return RAMPS.includes(s.ramp) ? s : { ...s, ramp: DEFAULTS.ramp };
		} catch {
			return { ...DEFAULTS };
		}
	}
	let s: Settings = browser ? loadTuning() : { ...DEFAULTS };
	$: if (browser) localStorage.setItem(TUNING_KEY, JSON.stringify(s));

	// ── Fetch and paint ──────────────────────────────────────────────────────────
	interface ServerStats {
		rows: number;
		marginPx: number;
		dbMs: number;
		decodeMs: number;
		rasterMs: number;
		activities: number;
		points: number;
		stopped: number;
	}
	const SRC = 'trackheat';
	/** The previous view's final image, above SRC while the new view is still a preview. */
	const KEEP = 'trackheat-keep';
	const DIM = 'trackheat-dim';
	const EMPTY_PNG =
		'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=';
	let map: maplibregl.Map | null = null;
	let canvas: HTMLCanvasElement | null = null;
	let srv: ServerStats | null = null;
	let fetchMs = 0;
	let paintMs = 0;
	let tierM = 0;
	let mpp = 0;
	let hot = { pixels: 0, maxCount: 0 };
	/** The last line counts and the grid window they cover; kernel and ramp repaint from them. */
	let counts: Float32Array | null = null;
	let countsGrid: HeatGrid | null = null;
	interface Shown {
		/** A blob URL this page owns, or null for the empty placeholder. */
		url: string | null;
		grid: HeatGrid | null;
		tierM: number;
		final: boolean;
	}
	/** What SRC shows, and the image KEEP holds (it owns its URL). */
	let base: Shown | null = null;
	let keep: Shown | null = null;
	let abort: AbortController | null = null;

	/** The view on the global grid at device pixels, capped at Z_MAX. */
	function viewGrid(m: maplibregl.Map): HeatGrid {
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
		const zr = Math.min(m.getZoom() + Math.log2(window.devicePixelRatio || 1), Z_MAX);
		return gridFromCorners(corners, zr);
	}

	/** Largest tier spacing <= stepPx raster pixels; the finest tier if none fits. */
	function pickTier(rasterMpp: number): PageData['tiers'][number] {
		const fits = data.tiers
			.filter((t) => t.distanceM <= s.stepPx * rasterMpp)
			.sort((a, c) => c.distanceM - a.distanceM);
		return fits[0] ?? [...data.tiers].sort((a, c) => a.distanceM - c.distanceM)[0];
	}

	function cornersOf(
		g: HeatGrid | null
	): [[number, number], [number, number], [number, number], [number, number]] {
		if (g) return gridCorners(g);
		const b = map!.getBounds();
		return [
			[b.getWest(), b.getNorth()],
			[b.getEast(), b.getNorth()],
			[b.getEast(), b.getSouth()],
			[b.getWest(), b.getSouth()]
		];
	}

	function revoke(url: string | null): void {
		if (url && url !== base?.url && url !== keep?.url) URL.revokeObjectURL(url);
	}

	function dropKeep(): void {
		if (!keep) return;
		const url = keep.url;
		keep = null;
		revoke(url);
		if (map?.getLayer(KEEP)) map.setLayoutProperty(KEEP, 'visibility', 'none');
	}

	/**
	 * A new view starts: the last final image stays on screen in its own layer,
	 * above the coarse preview that fills the rest, until this view's final lands.
	 * Not on a zoom-out: the old image shrinks to a box of thin lines inside the
	 * coarse heat, so the preview replaces everything as before.
	 */
	function holdLastFinal(zr: number): void {
		if (!map || !base?.final || !base.url || !base.grid || zr < base.grid.zr) {
			dropKeep();
			return;
		}
		dropKeep();
		keep = base;
		(map.getSource(KEEP) as maplibregl.ImageSource).updateImage({
			url: keep.url!,
			coordinates: cornersOf(keep.grid)
		});
	}

	function show(url: string, g: HeatGrid | null, tierM: number, final: boolean): void {
		const src = map?.getSource(SRC) as maplibregl.ImageSource | undefined;
		if (!src || !map) return;
		src.updateImage({ url, coordinates: cornersOf(g) });
		const old = base?.url ?? null;
		base = { url: url.startsWith('blob:') ? url : null, grid: g, tierM, final };
		revoke(old);
		// The held image only covers a coarser preview; this view's final replaces it.
		if (final || !g) dropKeep();
		else if (keep)
			map.setLayoutProperty(KEEP, 'visibility', keep.tierM < tierM ? 'visible' : 'none');
	}

	/** The preview pass reads this many tiers coarser: 1/16 the fixes, back in ~0.2-0.3 s. */
	const PREVIEW_STEPS = 4;
	let progress: { done: number; total: number } | null = null;
	/** Which pass the shown image is from. */
	let shownPass: 'preview' | 'final' | null = null;

	async function fetchCounts(
		q: URLSearchParams,
		tier: PageData['tiers'][number],
		signal: AbortSignal
	): Promise<{ counts: Float32Array; stats: ServerStats }> {
		q.set('tier', String(tier.log2M));
		const r = await fetch(`/api/heat?${q}`, { credentials: 'include', signal });
		if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
		// Content-Encoding: deflate, so the browser has already inflated it.
		const buf = await r.arrayBuffer();
		return {
			counts: Float32Array.from(new Uint16Array(buf)),
			stats: JSON.parse(r.headers.get('X-Heat-Stats') ?? 'null')
		};
	}

	/**
	 * Two passes fired together, as route analysis shows its stats chunk by chunk:
	 * a coarse tier paints first, the view's own tier replaces it.
	 */
	async function refresh(): Promise<void> {
		if (!map) return;
		abort?.abort();
		const ctrl = (abort = new AbortController());
		const devices = get(selectedDevices);
		if (devices.length === 0) {
			srv = null;
			counts = null;
			progress = null;
			shownPass = null;
			show(EMPTY_PNG, null, 0, false);
			return;
		}
		const g = viewGrid(map);
		holdLastFinal(g.zr);
		const tier = pickTier(gridMpp(g));
		const coarsest = Math.max(...data.tiers.map((t) => t.log2M));
		const preview = data.tiers.find(
			(t) => t.log2M === Math.min(tier.log2M + PREVIEW_STEPS, coarsest)
		);
		const passes = preview && preview.log2M !== tier.log2M ? [preview, tier] : [tier];
		const q = new URLSearchParams({
			device_ids: encodeDeviceRefs(devices),
			t_start: t_start.toISOString(),
			t_end: t_end.toISOString(),
			zr: String(g.zr),
			x0: String(g.x0),
			y0: String(g.y0),
			w: String(g.w),
			h: String(g.h)
		});
		for (const k of Object.keys(HEAT_DEFAULTS) as (keyof HeatSettings)[]) q.set(k, String(s[k]));
		progress = { done: 0, total: passes.length };
		let finalShown = false;
		const t0 = performance.now();
		try {
			await Promise.all(
				passes.map(async (pt, i) => {
					const isFinal = i === passes.length - 1;
					const got = await fetchCounts(new URLSearchParams(q), pt, ctrl.signal);
					if (ctrl.signal.aborted) return;
					progress = { done: (progress?.done ?? 0) + 1, total: passes.length };
					if (!isFinal && finalShown) return;
					finalShown ||= isFinal;
					srv = got.stats;
					fetchMs = Math.round(performance.now() - t0);
					counts = got.counts;
					countsGrid = g;
					tierM = pt.distanceM;
					mpp = gridMpp(g);
					shownPass = isFinal ? 'final' : 'preview';
					paint();
				})
			);
		} catch (e) {
			if (!(e instanceof DOMException && e.name === 'AbortError')) console.error('heat', e);
		} finally {
			if (abort === ctrl) progress = null;
		}
	}

	let paintSeq = 0;

	/**
	 * Clears a preview where the held finer image sits: that image is partly
	 * transparent, and the coarse heat under it showed through.
	 */
	function clearFootprint(rgba: Uint8ClampedArray, g: HeatGrid, k: HeatGrid): void {
		const sc = worldPx(g.zr) / worldPx(k.zr);
		const x0 = Math.max(0, Math.round(k.x0 * sc - g.x0));
		const x1 = Math.min(g.w, Math.round((k.x0 + k.w) * sc - g.x0));
		const y0 = Math.max(0, Math.round(k.y0 * sc - g.y0));
		const y1 = Math.min(g.h, Math.round((k.y0 + k.h) * sc - g.y0));
		if (x1 <= x0) return;
		for (let y = y0; y < y1; y++) rgba.fill(0, (y * g.w + x0) * 4, (y * g.w + x1) * 4);
	}

	/** Blur, normalize and colour the last counts; arguments are the reactive dependencies. */
	function paint(..._deps: unknown[]): void {
		const g = countsGrid;
		if (!map || !canvas || !counts || !g) return;
		const t0 = performance.now();
		const seq = ++paintSeq;
		const shownTierM = tierM;
		const final = shownPass === 'final';
		const k = Math.round(s.kernel);
		const src = k > 0 ? boxBlur(counts, g.w, g.h, k) : counts;
		const out = colorize(src, g.w, g.h, s.ramp);
		if (!final && keep?.grid && keep.tierM < shownTierM) clearFootprint(out.rgba, g, keep.grid);
		hot = { pixels: out.pixels, maxCount: out.maxCount };
		canvas.width = g.w;
		canvas.height = g.h;
		canvas.getContext('2d')!.putImageData(new ImageData(out.rgba, g.w, g.h), 0, 0);
		canvas.toBlob((b) => {
			// toBlob is async: a preview finishing its encode late must not cover the final.
			if (!b || seq !== paintSeq) return;
			show(URL.createObjectURL(b), g, shownTierM, final);
			paintMs = Math.round(performance.now() - t0);
		});
	}

	let timer: ReturnType<typeof setTimeout> | null = null;
	/** Arguments are the reactive dependencies only. */
	function schedule(..._deps: unknown[]): void {
		if (timer) clearTimeout(timer);
		timer = setTimeout(refresh, 250);
	}
	const onMoveEnd = () => schedule();

	function onMapReady(m: maplibregl.Map): () => void {
		const ready = () => {
			// First: cornersOf(null) below reads the map's bounds.
			map = m;
			canvas = document.createElement('canvas');
			m.addLayer({
				id: DIM,
				type: 'background',
				paint: { 'background-color': '#05060a', 'background-opacity': s.dim }
			});
			const b = m.getBounds();
			m.addSource(SRC, {
				type: 'image',
				url: EMPTY_PNG,
				coordinates: [
					[b.getWest(), b.getNorth()],
					[b.getEast(), b.getNorth()],
					[b.getEast(), b.getSouth()],
					[b.getWest(), b.getSouth()]
				]
			});
			m.addLayer({
				id: SRC,
				type: 'raster',
				source: SRC,
				paint: { 'raster-fade-duration': 0, 'raster-resampling': 'linear' }
			});
			m.addSource(KEEP, { type: 'image', url: EMPTY_PNG, coordinates: cornersOf(null) });
			m.addLayer({
				id: KEEP,
				type: 'raster',
				source: KEEP,
				layout: { visibility: 'none' },
				paint: { 'raster-fade-duration': 0, 'raster-resampling': 'linear' }
			});
			m.on('moveend', onMoveEnd);
			schedule();
		};
		if (m.isStyleLoaded()) ready();
		else m.once('style.load', ready);
		return () => {
			m.off('style.load', ready);
			m.off('moveend', onMoveEnd);
			if (timer) clearTimeout(timer);
			abort?.abort();
			for (const u of [base?.url, keep?.url]) if (u) URL.revokeObjectURL(u);
			base = keep = null;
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
	$: if (map) paint(s.kernel, s.ramp);
	$: if (map?.getLayer(DIM)) map.setPaintProperty(DIM, 'background-opacity', s.dim);
</script>

<MapWorkspace
	devices={visibleDevices}
	serverNames={data.serverNames ?? {}}
	prefs={data.user?.prefs ?? USER_PREFS_DEFAULTS}
	{disabledCount}
	bind:t_start
	bind:t_end
	{initialViewState}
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

{#snippet slider(label: string, key: keyof Settings, min: number, max: number, step: number)}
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
			{@render slider('step px', 'stepPx', 1, 16, 1)}
			{@render slider('kernel px', 'kernel', 0, 10, 1)}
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
			<div class="lh-actions">
				<button onclick={() => navigator.clipboard.writeText(JSON.stringify(s))}>Copy values</button
				>
				<button onclick={() => (s = { ...DEFAULTS })}>Reset</button>
			</div>
			{#if srv}
				<div class="lh-stat">
					{shownPass === 'preview' ? 'preview' : 'final'} · fetch {fetchMs} ms (db {srv.dbMs} · decode
					{srv.decodeMs} · raster {srv.rasterMs}) · paint
					{paintMs} ms
				</div>
				<div class="lh-stat">
					{srv.rows.toLocaleString()} rows @ {tierM} m · margin {srv.marginPx} px · raster
					{mpp.toFixed(2)} m/px · {srv.activities.toLocaleString()} activities ·
					{srv.stopped.toLocaleString()} stopped dropped · {hot.pixels.toLocaleString()} hot px · max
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
