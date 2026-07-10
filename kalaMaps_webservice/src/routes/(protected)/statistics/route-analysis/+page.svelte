<script lang="ts">
	import { onDestroy } from 'svelte';
	import type maplibregl from 'maplibre-gl';
	import { browser } from '$app/environment';
	import { scaleLinear } from 'd3-scale';
	import DeckGLOverlay from '$lib/components/map/DeckGLOverlay.svelte';
	import MapShell from '$lib/components/map/MapShell.svelte';
	import SidebarLayout from '$lib/components/SidebarLayout.svelte';
	import TopBar from '$lib/components/TopBar.svelte';
	import StatsMenuSheet from '$lib/components/stats/StatsMenuSheet.svelte';
	import {
		STATS_TOOLS,
		lastStatsTool,
		rememberStatsTool,
		statsMenuRequest
	} from '$lib/components/stats/tools';
	import BottomMenu from '$lib/components/BottomMenu.svelte';
	import { turboColor } from '$lib/utils/colormap';
	import { getInitialViewState } from '$lib/utils/viewStateUrl';
	import { queryOSRMRoute } from '$lib/utils/osrm_router.js';
	import {
		buildSpeedGrid,
		buildFoldGrid,
		type SpeedPositionRow,
		type FoldPositionRow
	} from '$lib/components/stats/routeChart';
	import type { SessionUser } from '$lib/types';

	interface SpeedResponse {
		mode: 'speed';
		edges: number[];
		n_floor: number;
		cells_total: number;
		cells_matched: number;
		positions: SpeedPositionRow[];
	}
	interface FoldResponse {
		mode: 'fold';
		bin_s: number;
		n_bins: number;
		min_kmh: number;
		cells_total: number;
		cells_matched: number;
		positions: FoldPositionRow[];
	}
	type RouteStatsResponse = SpeedResponse | FoldResponse;

	interface PageData {
		user: SessionUser;
		mapDefaults: { latitude: number; longitude: number; zoom: number };
	}
	export let data: PageData;

	// ── Tool menu (see stats/tools.ts) ───────────────────────────────────────────
	const TOOL = STATS_TOOLS.find((t) => t.href === '/statistics/route-analysis')!;
	let menuOpen = false;
	if (browser) {
		menuOpen = lastStatsTool() === null;
		rememberStatsTool(TOOL.href);
	}
	// Bottom-nav "Statistics" while already here = TOGGLE the tool sheet.
	$: if (browser && $statsMenuRequest > 0) {
		menuOpen = !menuOpen;
		if (menuOpen) panelOpen = true;
		statsMenuRequest.set(0);
	}

	// ── State ────────────────────────────────────────────────────────────────────
	const HOURS = Array.from({ length: 24 }, (_, i) => i);

	let start: [number, number] | null = null; // [lon, lat]
	let end: [number, number] | null = null;
	let route: { coords: [number, number][]; distanceKm: number } | null = null;
	let routeLoading = false;
	let routeError: string | null = null;
	let mode: 'speed' | 'fold' = 'speed';
	let hour: number | null = null; // speed mode only; null = all-time
	let stats: RouteStatsResponse | null = null;
	let statsLoading = false;
	let statsError: string | null = null;
	let panelOpen = true;

	// ── Map ──────────────────────────────────────────────────────────────────────
	// Same camera-continuity rule as travel-time: last in-session view wins over
	// the configured default (no ViewportManager — this page only inherits).
	const initialViewState = getInitialViewState({
		longitude: data.mapDefaults.longitude,
		latitude: data.mapDefaults.latitude,
		zoom: data.mapDefaults.zoom,
		pitch: 0,
		bearing: 0
	});

	// First click sets START, second sets END, further clicks move END.
	function setupMap(m: maplibregl.Map) {
		m.on('click', (e) => {
			const c: [number, number] = [e.lngLat.lng, e.lngLat.lat];
			if (!start) start = c;
			else end = c;
		});
	}

	function clearAll() {
		start = null;
		end = null;
		route = null;
		routeKey = '';
		routeError = null;
		stats = null;
		statsError = null;
		statsCache.clear();
	}

	// ── Route (client-side OSRM, current routeProfile store) ─────────────────────
	let routeKey = '';
	$: if (browser && start && end) {
		const k = `${start[0]},${start[1]}|${end[0]},${end[1]}`;
		if (k !== routeKey) {
			routeKey = k;
			fetchRoute(start, end);
		}
	}

	async function fetchRoute(s: [number, number], e: [number, number]) {
		const key = routeKey;
		routeLoading = true;
		routeError = null;
		route = null;
		stats = null;
		statsError = null;
		statsCache.clear();
		try {
			const routes = await queryOSRMRoute(s, e);
			if (key !== routeKey) return; // endpoints moved while in flight
			if (routes.length === 0) throw new Error('No route found');
			route = {
				coords: routes[0].geometry.coordinates as [number, number][],
				distanceKm: routes[0].distance / 1000
			};
		} catch (err) {
			if (key !== routeKey) return;
			routeError = err instanceof Error ? err.message : String(err);
		} finally {
			if (key === routeKey) routeLoading = false;
		}
	}

	// ── Stats fetch (cached per mode/hour; single request in flight) ─────────────
	const statsCache = new Map<string, RouteStatsResponse>();
	let inflight = false;

	function statsKey(): string {
		return mode === 'speed' ? `speed:${hour ?? 'all'}` : 'fold';
	}

	async function requestStats(): Promise<void> {
		if (!route) return;
		const key = statsKey();
		const cached = statsCache.get(key);
		if (cached) {
			// Mode/hour switch back onto already-fetched params: instant.
			stats = cached;
			statsError = null;
			return;
		}
		if (inflight) return; // the completion path below reconciles moved params
		inflight = true;
		statsLoading = true;
		statsError = null;
		const reqRouteKey = routeKey;
		try {
			const body: { coords: [number, number][]; mode: string; hour?: number } = {
				coords: route.coords,
				mode
			};
			if (mode === 'speed' && hour !== null) body.hour = hour;
			const res = await fetch('/api/route-stats', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(body)
			});
			const payload: unknown = await res.json().catch(() => ({}));
			if (!res.ok) {
				throw new Error((payload as { error?: string }).error ?? `HTTP ${res.status}`);
			}
			if (reqRouteKey === routeKey) {
				statsCache.set(key, payload as RouteStatsResponse);
				if (statsKey() === key) stats = payload as RouteStatsResponse;
			}
		} catch (e) {
			if (reqRouteKey === routeKey && statsKey() === key) {
				statsError = e instanceof Error ? e.message : String(e);
				stats = null;
			}
		} finally {
			inflight = false;
			statsLoading = false;
		}
		// Mode/hour or the route itself moved while in flight — go again.
		if (reqRouteKey !== routeKey || statsKey() !== key) requestStats();
	}

	$: if (browser && route) {
		// Touch reactive deps so Svelte re-runs this block when they change.
		// eslint-disable-next-line @typescript-eslint/no-unused-expressions
		(mode, hour);
		requestStats();
	}

	// ── Chart (canvas heatmap; all math in routeChart.ts) ────────────────────────
	let chartWrap: HTMLDivElement | null = null;
	let chartCanvas: HTMLCanvasElement | null = null;
	let resizeObs: ResizeObserver | null = null;
	let observedEl: HTMLElement | null = null;

	$: if (browser && chartWrap && chartWrap !== observedEl) {
		resizeObs?.disconnect();
		observedEl = chartWrap;
		resizeObs = new ResizeObserver(() => drawChart());
		resizeObs.observe(chartWrap);
	}

	$: if (browser && chartCanvas && stats) drawChart();

	onDestroy(() => {
		resizeObs?.disconnect();
	});

	function drawChart() {
		if (!chartCanvas || !chartWrap || !stats || !route) return;
		const ctx = chartCanvas.getContext('2d');
		if (!ctx) return;

		const cssW = chartWrap.clientWidth || 300;
		const cssH = 260;
		const dpr = window.devicePixelRatio || 1;
		chartCanvas.width = Math.round(cssW * dpr);
		chartCanvas.height = Math.round(cssH * dpr);
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

		// Thin hand-drawn axis margins around the heatmap plot area.
		const mL = 40;
		const mR = 8;
		const mT = 6;
		const mB = 30;
		const plotW = Math.max(10, cssW - mL - mR);
		const plotH = cssH - mT - mB;

		ctx.fillStyle = '#1e1e1e';
		ctx.fillRect(0, 0, cssW, cssH);

		const routeKm = route.distanceKm;
		const grid =
			stats.mode === 'speed'
				? buildSpeedGrid(stats.positions, stats.edges, routeKm)
				: buildFoldGrid(stats.positions, stats.n_bins, routeKm);

		// Grid → ImageData (grid row 0 = chart bottom), scaled into the plot rect.
		const img = ctx.createImageData(grid.nCols, grid.nRows);
		for (let r = 0; r < grid.nRows; r++) {
			const py = grid.nRows - 1 - r;
			for (let c = 0; c < grid.nCols; c++) {
				const v = grid.values[r * grid.nCols + c];
				const o = (py * grid.nCols + c) * 4;
				if (v > 0) {
					const [cr, cg, cb] = turboColor(v);
					img.data[o] = cr;
					img.data[o + 1] = cg;
					img.data[o + 2] = cb;
				} else {
					// Empty bin or unmatched column: background — honest data gap.
					img.data[o] = 30;
					img.data[o + 1] = 30;
					img.data[o + 2] = 30;
				}
				img.data[o + 3] = 255;
			}
		}
		const off = document.createElement('canvas');
		off.width = grid.nCols;
		off.height = grid.nRows;
		off.getContext('2d')?.putImageData(img, 0, 0);
		// Upscaling: crisp cell blocks; downscaling: average so rows aren't dropped.
		ctx.imageSmoothingEnabled = plotW < grid.nCols || plotH < grid.nRows;
		ctx.drawImage(off, mL, mT, plotW, plotH);
		ctx.imageSmoothingEnabled = true;

		// Axes: ~5 ticks each (d3-scale for the tick math only).
		const yMax = stats.mode === 'speed' ? stats.edges[stats.edges.length - 1] : 60;
		const x = scaleLinear()
			.domain([0, routeKm])
			.range([mL, mL + plotW]);
		const y = scaleLinear()
			.domain([0, yMax])
			.range([mT + plotH, mT]);
		ctx.fillStyle = '#9e9e9e';
		ctx.strokeStyle = '#9e9e9e';
		ctx.lineWidth = 1;
		ctx.font = '10px sans-serif';

		ctx.textAlign = 'center';
		ctx.textBaseline = 'top';
		for (const t of x.ticks(5)) {
			const px = x(t);
			ctx.beginPath();
			ctx.moveTo(px, mT + plotH);
			ctx.lineTo(px, mT + plotH + 3);
			ctx.stroke();
			ctx.fillText(String(t), px, mT + plotH + 5);
		}
		ctx.font = '11px sans-serif';
		ctx.fillText('km', mL + plotW / 2, mT + plotH + 17);

		ctx.font = '10px sans-serif';
		ctx.textAlign = 'right';
		ctx.textBaseline = 'middle';
		for (const t of y.ticks(5)) {
			const py = y(t);
			ctx.beginPath();
			ctx.moveTo(mL - 3, py);
			ctx.lineTo(mL, py);
			ctx.stroke();
			ctx.fillText(String(t), mL - 5, py);
		}
		ctx.save();
		ctx.translate(10, mT + plotH / 2);
		ctx.rotate(-Math.PI / 2);
		ctx.font = '11px sans-serif';
		ctx.textAlign = 'center';
		ctx.fillText(stats.mode === 'speed' ? 'km/h' : 'min of hour', 0, 0);
		ctx.restore();
	}

	// ── DeckGL layer config ───────────────────────────────────────────────────────
	interface EndpointDatum {
		position: [number, number];
		color: [number, number, number, number];
	}
	$: endpointData = [
		...(start ? [{ position: start, color: [34, 197, 94, 255] } as EndpointDatum] : []),
		...(end ? [{ position: end, color: [239, 68, 68, 255] } as EndpointDatum] : [])
	];
	$: deckLayerConfigs = [
		...(route
			? [
					{
						id: 'route-path',
						type: 'PathLayer',
						visible: true,
						props: {
							data: [{ path: route.coords }],
							getPath: (d: { path: [number, number][] }) => d.path,
							getColor: [59, 130, 246, 220],
							widthUnits: 'pixels',
							getWidth: 4,
							capRounded: true,
							jointRounded: true,
							pickable: false
						}
					}
				]
			: []),
		...(endpointData.length > 0
			? [
					{
						id: 'route-endpoints',
						type: 'ScatterplotLayer',
						visible: true,
						props: {
							data: endpointData,
							getPosition: (d: EndpointDatum) => d.position,
							getFillColor: (d: EndpointDatum) => d.color,
							radiusMinPixels: 6,
							radiusMaxPixels: 6,
							pickable: false
						},
						updateTriggers: { getFillColor: [endpointData.length] }
					}
				]
			: [])
	];
</script>

<svelte:head>
	<title>KalaMaps - Statistics · Route analysis</title>
</svelte:head>

<MapShell {initialViewState} onmapready={setupMap}>
	{#snippet overlay(map)}
		{#if map}
			<DeckGLOverlay {map} layerConfigs={deckLayerConfigs} />
		{/if}
	{/snippet}

	<SidebarLayout {panelOpen} scrollablePanel>
		{#snippet header()}
			<TopBar
				leftIcon="route"
				rightIcon="tune"
				on:toggleDevices={() => {
					panelOpen = !panelOpen;
				}}
			/>
		{/snippet}

		{#snippet panel()}
			{#if !start || !end}
				<p class="hint">Click the map to set start, then end.</p>
			{/if}

			<div class="control-section">
				<div class="section-label">Mode</div>
				<div class="btn-group">
					<button
						class="btn"
						class:active={mode === 'speed'}
						on:click={() => (mode = 'speed')}
						title="Speed distribution per position along the route">Speed × distance</button
					>
					<button
						class="btn"
						class:active={mode === 'fold'}
						on:click={() => (mode = 'fold')}
						title="When within the hour traffic passes each position (15 s bins)"
						>Minute-of-hour</button
					>
				</div>
			</div>

			{#if mode === 'speed'}
				<div class="control-section">
					<div class="section-label">Hour filter</div>
					<select class="hour-select" bind:value={hour}>
						<option value={null}>All hours</option>
						{#each HOURS as h (h)}
							<option value={h}>{String(h).padStart(2, '0')}:00</option>
						{/each}
					</select>
				</div>
			{/if}

			{#if stats}
				<div class="control-section">
					<div class="chart-wrap" bind:this={chartWrap}>
						<canvas bind:this={chartCanvas} class="chart-canvas"></canvas>
					</div>
				</div>
			{/if}

			<div class="control-section">
				{#if routeLoading || statsLoading}
					<div class="status-row">
						<span class="spinner"></span>
						<span class="status-text">{routeLoading ? 'Routing…' : 'Computing…'}</span>
					</div>
				{:else if routeError}
					<div class="status-error">{routeError}</div>
				{:else if statsError}
					<div class="status-error">{statsError}</div>
				{:else if stats}
					<div class="status-ok">
						<span>{stats.cells_matched} of {stats.cells_total} cells have data</span>
						{#if route}
							<span class="muted">{route.distanceKm.toFixed(1)} km</span>
						{/if}
					</div>
				{/if}
			</div>

			<div class="control-section">
				<button class="btn clear-btn" on:click={clearAll} disabled={!start}>Clear</button>
			</div>
		{/snippet}
		{#snippet bottom()}
			<BottomMenu />
			{#if menuOpen}
				<StatsMenuSheet current={TOOL.href} on:close={() => (menuOpen = false)} />
			{/if}
		{/snippet}
	</SidebarLayout>
</MapShell>

<style>
	/* ── Controls ── */
	.control-section {
		margin-bottom: 14px;
	}

	.section-label {
		font-size: 0.85em;
		color: #aaa;
		margin-bottom: 6px;
		display: block;
	}

	.btn-group {
		display: flex;
		gap: 4px;
	}
	.btn {
		flex: 1;
		padding: 4px 0;
		background: #2a2a2a;
		color: #ccc;
		border: 1px solid #444;
		border-radius: 4px;
		cursor: pointer;
		font-size: 12px;
		transition: background 0.15s;
	}
	.btn.active {
		background: #4a90e2;
		color: #fff;
		border-color: #4a90e2;
	}
	.btn:hover:not(.active):not(:disabled) {
		background: #333;
	}
	.btn:disabled {
		color: #666;
		cursor: default;
	}

	.clear-btn {
		width: 100%;
	}

	.hour-select {
		width: 100%;
		padding: 4px 6px;
		background: #2a2a2a;
		color: #ccc;
		border: 1px solid #444;
		border-radius: 4px;
		font-size: 12px;
		cursor: pointer;
	}

	.hint {
		font-size: 12px;
		color: #888;
		margin: 0 0 14px;
		line-height: 1.5;
	}

	/* ── Chart ── */
	.chart-wrap {
		width: 100%;
	}
	.chart-canvas {
		display: block;
		width: 100%;
		height: 260px;
		border-radius: 4px;
		background: #1e1e1e;
	}

	/* ── Status ── */
	.status-row {
		display: flex;
		align-items: center;
		gap: 8px;
		font-size: 12px;
		color: #aaa;
	}
	.spinner {
		display: inline-block;
		width: 12px;
		height: 12px;
		border: 2px solid #555;
		border-top-color: #4a90e2;
		border-radius: 50%;
		animation: spin 0.7s linear infinite;
	}
	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}

	.status-ok {
		display: flex;
		justify-content: space-between;
		font-size: 12px;
		color: #ccc;
	}
	.muted {
		color: #666;
	}

	.status-error {
		font-size: 12px;
		color: #f87171;
	}
</style>
