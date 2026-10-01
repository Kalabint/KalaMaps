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
	const DIM = 'trackheat-dim';
	const EMPTY_PNG =
		'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
	let map: maplibregl.Map | null = null;
	let canvas: HTMLCanvasElement | null = null;
	let loading = false;
	let srv: ServerStats | null = null;
	let fetchMs = 0;
	let paintMs = 0;
	let tierM = 0;
	let mpp = 0;
	let hot = { pixels: 0, maxCount: 0 };
	/** The last line counts and the grid window they cover; kernel and ramp repaint from them. */
	let counts: Float32Array | null = null;
	let countsGrid: HeatGrid | null = null;
	let shownUrl: string | null = null;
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

	function show(url: string, g: HeatGrid | null): void {
		const src = map?.getSource(SRC) as maplibregl.ImageSource | undefined;
		if (!src || !map) return;
		const b = map.getBounds();
		src.updateImage({
			url,
			coordinates: g
				? gridCorners(g)
				: [
						[b.getWest(), b.getNorth()],
						[b.getEast(), b.getNorth()],
						[b.getEast(), b.getSouth()],
						[b.getWest(), b.getSouth()]
					]
		});
		if (shownUrl) URL.revokeObjectURL(shownUrl);
		shownUrl = url.startsWith('blob:') ? url : null;
	}

	async function refresh(): Promise<void> {
		if (!map) return;
		abort?.abort();
		const ctrl = (abort = new AbortController());
		const devices = get(selectedDevices);
		if (devices.length === 0) {
			srv = null;
			counts = null;
			show(EMPTY_PNG, null);
			return;
		}
		const g = viewGrid(map);
		const tier = pickTier(gridMpp(g));
		const q = new URLSearchParams({
			device_ids: encodeDeviceRefs(devices),
			t_start: t_start.toISOString(),
			t_end: t_end.toISOString(),
			zr: String(g.zr),
			x0: String(g.x0),
			y0: String(g.y0),
			w: String(g.w),
			h: String(g.h),
			tier: String(tier.log2M)
		});
		for (const k of Object.keys(HEAT_DEFAULTS) as (keyof HeatSettings)[]) q.set(k, String(s[k]));
		loading = true;
		const t0 = performance.now();
		try {
			const r = await fetch(`/api/heat?${q}`, { credentials: 'include', signal: ctrl.signal });
			if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
			// Content-Encoding: deflate, so the browser has already inflated it.
			const buf = await r.arrayBuffer();
			if (ctrl.signal.aborted) return;
			srv = JSON.parse(r.headers.get('X-Heat-Stats') ?? 'null');
			fetchMs = Math.round(performance.now() - t0);
			counts = Float32Array.from(new Uint16Array(buf));
			countsGrid = g;
			tierM = tier.distanceM;
			mpp = gridMpp(g);
			paint();
		} catch (e) {
			if (!(e instanceof DOMException && e.name === 'AbortError')) console.error('heat', e);
		} finally {
			if (abort === ctrl) loading = false;
		}
	}

	/** Blur, normalize and colour the last counts; arguments are the reactive dependencies. */
	function paint(..._deps: unknown[]): void {
		const g = countsGrid;
		if (!map || !canvas || !counts || !g) return;
		const t0 = performance.now();
		const k = Math.round(s.kernel);
		const src = k > 0 ? boxBlur(counts, g.w, g.h, k) : counts;
		const out = colorize(src, g.w, g.h, s.ramp);
		hot = { pixels: out.pixels, maxCount: out.maxCount };
		canvas.width = g.w;
		canvas.height = g.h;
		canvas.getContext('2d')!.putImageData(new ImageData(out.rgba, g.w, g.h), 0, 0);
		canvas.toBlob((b) => {
			if (!b || g !== countsGrid) return;
			show(URL.createObjectURL(b), g);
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
			map = m;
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
			if (shownUrl) URL.revokeObjectURL(shownUrl);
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
			<div class="lh-title">Filter {loading ? '· loading' : ''}</div>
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
					fetch {fetchMs} ms (db {srv.dbMs} · decode {srv.decodeMs} · raster {srv.rasterMs}) · paint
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
	.lh-stat {
		color: #aaa;
		font-variant-numeric: tabular-nums;
	}
</style>
