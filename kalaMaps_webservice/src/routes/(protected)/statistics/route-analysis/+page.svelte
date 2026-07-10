<script lang="ts">
	import { onDestroy } from 'svelte';
	import { browser } from '$app/environment';
	import { scaleLinear } from 'd3-scale';
	import DeckGLOverlay from '$lib/components/map/DeckGLOverlay.svelte';
	import MapShell from '$lib/components/map/MapShell.svelte';
	import RouteInfoPanel from '$lib/components/map/RouteInfoPanel.svelte';
	import RouteEndpointMarkers from '$lib/components/map/RouteEndpointMarkers.svelte';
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
	import { handleMapClick } from '$lib/utils/osrm_router.js';
	import { routingMode } from '$lib/stores/ui';
	import { routeLayerData, routeInfo, routeEndpoints } from '$lib/stores/shared';
	import { cumulativeKm, pointAtKm } from '$lib/utils/routeGeometry';
	import {
		buildSpeedGrid,
		buildFoldGrid,
		gaussianSmoothMasked,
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
		// This page IS the route tool - planning on by default, no extra tap. Off
		// again on leave: a still-armed planner would hijack plain map-page clicks.
		routingMode.set(true);
	}
	// Bottom-nav "Statistics" while already here = TOGGLE the tool sheet.
	$: if (browser && $statsMenuRequest > 0) {
		menuOpen = !menuOpen;
		if (menuOpen) panelOpen = true;
		statsMenuRequest.set(0);
	}

	// ── State ────────────────────────────────────────────────────────────────────
	const HOURS = Array.from({ length: 24 }, (_, i) => i);
	const CHART_ML = 40; // chart plot margins, shared by drawChart and the hover map
	const CHART_MR = 8;

	let mode: 'speed' | 'fold' = 'speed';
	let hour: number | null = null; // speed mode only; null = all-time
	let smooth = true; // speed mode: POC's gaussian display smoothing (masked)
	let hoverKm: number | null = null; // chart hover -> map marker + chart guide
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

	// ── Route: the MAP PAGE's planner, shared stores and all ─────────────────────
	// Clicks go through osrm_router.handleMapClick gated by the TopBar routing
	// toggle; the route (and its opaque map styling) lives in routeLayerData /
	// routeInfo / routeEndpoints, so a route planned here IS the map page's route
	// (and vice versa), and RouteInfoPanel provides clear / reset / endpoint edit
	// / profile switching — one planner, two consumers.
	$: route =
		$routeInfo.length > 0
			? {
					// routeInfo coords carry the render z-offset; the stats API wants [lon, lat]
					coords: $routeInfo[0].coords.map((c) => [c[0], c[1]] as [number, number]),
					distanceKm: $routeInfo[0].distance / 1000
				}
			: null;

	// A new route (endpoints changed) invalidates the per-mode stats cache.
	let routeKey = '';
	$: {
		const k = $routeEndpoints
			? `${$routeEndpoints.start.join(',')}|${$routeEndpoints.end.join(',')}`
			: '';
		if (k !== routeKey) {
			routeKey = k;
			stats = null;
			statsError = null;
			statsCache.clear();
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

	// Chart <-> map linking: hovering the chart at a distance shows that point on
	// the route (routeGeometry.ts owns the interpolation math).
	$: routeCum = route ? cumulativeKm(route.coords) : null;
	$: hoverPoint =
		route && routeCum && hoverKm !== null ? pointAtKm(route.coords, routeCum, hoverKm) : null;

	function chartKmFromEvent(e: PointerEvent): number | null {
		if (!chartCanvas || !route) return null;
		const rect = chartCanvas.getBoundingClientRect();
		const plotW = rect.width - CHART_ML - CHART_MR;
		const px = e.clientX - rect.left - CHART_ML;
		if (plotW <= 0 || px < 0 || px > plotW) return null;
		return (px / plotW) * route.distanceKm;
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

	$: if (browser && chartCanvas && stats) {
		// Touch `smooth`/`hoverKm` so toggle and hover re-render the chart.
		// eslint-disable-next-line @typescript-eslint/no-unused-expressions
		(smooth, hoverKm);
		drawChart();
	}

	onDestroy(() => {
		resizeObs?.disconnect();
		if (browser) routingMode.set(false);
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
		const mL = CHART_ML;
		const mR = CHART_MR;
		const mT = 6;
		const mB = 30;
		const plotW = Math.max(10, cssW - mL - mR);
		const plotH = cssH - mT - mB;

		ctx.fillStyle = '#1e1e1e';
		ctx.fillRect(0, 0, cssW, cssH);

		const routeKm = route.distanceKm;
		const raw =
			stats.mode === 'speed'
				? buildSpeedGrid(stats.positions, stats.edges, routeKm)
				: buildFoldGrid(stats.positions, stats.n_bins, routeKm);
		// POC blur σ: 0.5 speed buckets × 1.0 distance columns; fold stays raw.
		const grid = stats.mode === 'speed' && smooth ? gaussianSmoothMasked(raw, 0.5, 1.0) : raw;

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

		// Hover guide: vertical line + km label at the hovered distance.
		if (hoverKm !== null) {
			const gx = x(Math.min(hoverKm, routeKm));
			ctx.strokeStyle = 'rgba(255,255,255,0.85)';
			ctx.beginPath();
			ctx.moveTo(gx, mT);
			ctx.lineTo(gx, mT + plotH);
			ctx.stroke();
			ctx.fillStyle = '#fff';
			ctx.font = '10px sans-serif';
			ctx.textAlign = gx > mL + plotW - 40 ? 'right' : 'left';
			ctx.textBaseline = 'top';
			ctx.fillText(`${hoverKm.toFixed(1)} km`, gx + (gx > mL + plotW - 40 ? -4 : 4), mT + 2);
		}
	}

	// ── DeckGL layer config: the map page's own route layers (opaque styling) ────
	$: deckLayerConfigs = [
		...$routeLayerData.map((layerConfig) => ({ ...layerConfig, type: 'PathLayer' })),
		...(hoverPoint
			? [
					{
						id: 'route-hover-marker',
						type: 'ScatterplotLayer',
						data: [{ position: hoverPoint }],
						getPosition: (d: { position: [number, number] }) => d.position,
						getFillColor: [255, 255, 255, 255],
						getLineColor: [30, 30, 30, 255],
						lineWidthMinPixels: 2,
						stroked: true,
						radiusMinPixels: 7,
						radiusMaxPixels: 7,
						pickable: false
					}
				]
			: [])
	];
</script>

<svelte:head>
	<title>KalaMaps - Statistics · Route analysis</title>
</svelte:head>

<MapShell {initialViewState}>
	{#snippet overlay(map)}
		{#if map}
			<DeckGLOverlay
				{map}
				layerConfigs={deckLayerConfigs}
				on:click={(e) => handleMapClick(e.detail.info, e.detail.event)}
			/>
			<RouteEndpointMarkers {map} />
		{/if}
		<RouteInfoPanel />
	{/snippet}

	<SidebarLayout {panelOpen} scrollablePanel>
		{#snippet header()}
			<TopBar
				leftIcon="route"
				rightIcon="tune"
				routing={$routingMode}
				on:toggleRouting={() => routingMode.update((m) => !m)}
				on:toggleDevices={() => {
					panelOpen = !panelOpen;
				}}
			/>
		{/snippet}

		{#snippet panel()}
			{#if !route}
				<p class="hint">
					{$routingMode
						? 'Click the map to set start, then end.'
						: 'Enable routing in the top bar (route icon), then click start and end.'}
				</p>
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
				<div class="control-section">
					<div class="btn-group">
						<button
							class="btn"
							class:active={smooth}
							on:click={() => (smooth = !smooth)}
							title="Gaussian display smoothing (data gaps stay unsmoothed)"
							>Smooth {smooth ? 'on' : 'off'}</button
						>
					</div>
				</div>
			{/if}

			{#if stats}
				<div class="control-section">
					<div class="chart-wrap" bind:this={chartWrap}>
						<canvas
							bind:this={chartCanvas}
							class="chart-canvas"
							on:pointermove={(e) => (hoverKm = chartKmFromEvent(e))}
							on:pointerleave={() => (hoverKm = null)}
						></canvas>
					</div>
				</div>
			{/if}

			<div class="control-section">
				{#if statsLoading}
					<div class="status-row">
						<span class="spinner"></span>
						<span class="status-text">Computing…</span>
					</div>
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
