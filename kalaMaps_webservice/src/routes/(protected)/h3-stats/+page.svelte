<!-- H3 Stats Heatmap page -->
<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import maplibregl from 'maplibre-gl';
	import { browser } from '$app/environment';
	import DeckGLOverlay from '$lib/components/map/DeckGLOverlay.svelte';
	import H3DirectionJoystick from '$lib/components/map/H3DirectionJoystick.svelte';
	import { ViewportManager } from '$lib/utils/viewport/ViewportManager';
	import { setViewportManager } from '$lib/utils/live/deviceFollower';
	import { getInitialViewState } from '$lib/utils/viewStateUrl';
	import { viewStateStore } from '$lib/stores/viewState';
	import { logger } from '$lib/logger';
	import { turboColor } from '$lib/utils/colormap';
	import { PrefetchManager, buildTileUrls, viewportCenterTiles, viewportAllTiles } from '$lib/utils/h3Prefetch';
	import { tileXY } from '$lib/utils/tileUtils';
	import BottomMenu from '$lib/components/BottomMenu.svelte';
	import 'maplibre-gl/dist/maplibre-gl.css';

	import {
		selectedTimeBin,
		selectedDirectionBin,
		colorMode,
		extruded,
		showHeatmap,
		collapseMode
	} from '$lib/stores/h3HeatmapStore';

	interface PageData { user: any; }
	export let data: PageData;

	// ── Time label ───────────────────────────────────────────────────────────
	const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
	function timeBinLabel(bin: number, mode: 'none' | 'day' | 'all'): string {
		if (mode === 'all') return 'All time';
		if (mode === 'day') return `${String(bin).padStart(2, '0')}:00 (all days)`;
		return `${DAYS[Math.floor(bin / 24)]} ${String(bin % 24).padStart(2, '0')}:00`;
	}

	// ── Panel open/close (mobile) ────────────────────────────────────────────
	let panelOpen = true;

	// ── Play ─────────────────────────────────────────────────────────────────
	let playing = false;
	let playInterval: ReturnType<typeof setInterval> | null = null;

	function togglePlay() {
		playing ? stopPlay() : startPlay();
	}

	function startPlay() {
		playing = true;
		playInterval = setInterval(() => {
			const max = $collapseMode === 'day' ? 23 : 167;
			const next = $selectedTimeBin >= max ? 0 : $selectedTimeBin + 1;
			// Only advance when the next bin is already cached — avoids asking DeckGL
			// to load mid-frame. If not cached yet, retry next tick (150ms).
			if (!loadedBins.length || loadedBins[next]) {
				selectedTimeBin.set(next);
			}
		}, 150);
	}

	function stopPlay() {
		playing = false;
		if (playInterval) { clearInterval(playInterval); playInterval = null; }
	}

	// ── Cache progress tracking ───────────────────────────────────────────────
	let loadedBins: boolean[] = [];
	let loadedCount = 0;
	let progressCanvas: HTMLCanvasElement | null = null;
	let rafId: number | null = null;

	function onBinLoaded(bin: number) {
		if (loadedBins[bin]) return;
		loadedBins[bin] = true;
		if (!rafId) {
			rafId = requestAnimationFrame(() => {
				rafId = null;
				redrawProgress();
			});
		}
	}

	function resetLoadedBins(total: number) {
		loadedBins = new Array(total).fill(false);
		loadedCount = 0;
		redrawProgress();
	}

	function redrawProgress() {
		if (!progressCanvas) return;
		const total = loadedBins.length;
		// Always recount from array — prevents display diverging from reality
		loadedCount = loadedBins.reduce((s, v) => s + (v ? 1 : 0), 0);
		if (total === 0) {
			const ctx = progressCanvas.getContext('2d');
			if (ctx) ctx.clearRect(0, 0, progressCanvas.width, progressCanvas.height);
			return;
		}
		const ctx = progressCanvas.getContext('2d');
		if (!ctx) return;
		const w = progressCanvas.width;
		const h = progressCanvas.height;

		ctx.fillStyle = '#2e2e2e';
		ctx.fillRect(0, 0, w, h);

		ctx.fillStyle = '#3a6ea8';
		for (let i = 0; i < total; i++) {
			if (!loadedBins[i]) continue;
			const x1 = Math.floor((i / total) * w);
			const x2 = Math.floor(((i + 1) / total) * w);
			ctx.fillRect(x1, 0, Math.max(1, x2 - x1), h);
		}
	}

	// Redraw cursor on bin change (no separate white marker — thumb handles it)
	$: if (browser && progressCanvas && loadedBins.length > 0) redrawProgress();

	// ── Prefetch system ───────────────────────────────────────────────────────
	let prefetchingCount = 0;
	const prefetcher = browser
		? new PrefetchManager(
				(n) => { prefetchingCount = n; },
				(bin) => { onBinLoaded(bin); }
			)
		: null;

	let warmCollapseMode = '';
	let warmDirectionBin: number | null | undefined = undefined;

	function maybeRestartWarm(collapse: typeof $collapseMode, dir: number | null) {
		if (!prefetcher || !map) return;
		if (collapse === warmCollapseMode && dir === warmDirectionBin) return;
		warmCollapseMode = collapse;
		warmDirectionBin = dir;

		prefetcher.cancel();
		stopPlay();

		if (collapse === 'all') {
			resetLoadedBins(0);
			return;
		}

		const maxBin = collapse === 'day' ? 23 : 167;
		resetLoadedBins(maxBin + 1);
		const z = Math.round(map.getZoom());
		const tiles = viewportCenterTiles(map, z);
		prefetcher.startWarm($selectedTimeBin, maxBin, tiles, z, collapse, dir);
	}

	$: if (browser) maybeRestartWarm($collapseMode, $selectedDirectionBin);

	function prefetchTimeBins(bin: number, mode: 'none' | 'day') {
		if (!prefetcher || !map) return;
		prefetcher.schedule(200, (signal) => {
			if (!map) return;
			const z = Math.round(map.getZoom());
			const tiles = viewportCenterTiles(map, z);
			const maxBin = mode === 'day' ? 23 : 167;
			const wrap = (b: number) => ((b % (maxBin + 1)) + maxBin + 1) % (maxBin + 1);
			for (const d of [-4, -3, -2, -1, 1, 2, 3, 4]) {
				const b = wrap(bin + d);
				prefetcher.fetch(buildTileUrls([b], tiles, z, mode, $selectedDirectionBin), signal, b);
			}
			const idleFn = () => {
				if (signal.aborted) return;
				for (const d of [-8, -7, -6, -5, 5, 6, 7, 8]) {
					const b = wrap(bin + d);
					prefetcher.fetch(buildTileUrls([b], tiles, z, mode, $selectedDirectionBin), signal, b);
				}
			};
			if ('requestIdleCallback' in window) (window as any).requestIdleCallback(idleFn);
			else idleFn();
		});
	}

	function prefetchDirs(dir: number | null) {
		if (!prefetcher || !map || dir === null) return;
		prefetcher.schedule(200, (signal) => {
			if (!map) return;
			const z = Math.round(map.getZoom());
			const tiles = viewportCenterTiles(map, z);
			const adjacent = [(dir + 10) % 12, (dir + 11) % 12, (dir + 1) % 12, (dir + 2) % 12];
			const urls = adjacent.flatMap((d) =>
				buildTileUrls([$selectedTimeBin], tiles, z, $collapseMode, d)
			);
			prefetcher.fetch(urls, signal);
		});
	}

	let viewportWarmTimer: ReturnType<typeof setTimeout> | null = null;

	function prefetchViewport() {
		if (!prefetcher || !map || $collapseMode === 'all') return;
		const z = Math.round(map.getZoom());

		// Immediately fetch current bin for all visible tiles
		const allTiles = viewportAllTiles(map, z);
		prefetcher.fetch(
			buildTileUrls([$selectedTimeBin], allTiles, z, $collapseMode, $selectedDirectionBin),
			new AbortController().signal
		);

		// After pan/zoom settles: reset progress bar and restart warm for new viewport
		if (viewportWarmTimer) clearTimeout(viewportWarmTimer);
		viewportWarmTimer = setTimeout(() => {
			viewportWarmTimer = null;
			if (!map || !prefetcher || $collapseMode === 'all') return;
			const collapse = $collapseMode as 'none' | 'day';
			const maxBin = collapse === 'day' ? 23 : 167;
			const newZ = Math.round(map.getZoom());
			const centerTiles = viewportCenterTiles(map, newZ);
			prefetcher.cancel();
			resetLoadedBins(maxBin + 1);
			prefetcher.startWarm($selectedTimeBin, maxBin, centerTiles, newZ, collapse, $selectedDirectionBin);
			warmCollapseMode = $collapseMode;
			warmDirectionBin = $selectedDirectionBin;
		}, 400);
	}

	$: if (browser && $collapseMode !== 'all') prefetchTimeBins($selectedTimeBin, $collapseMode as 'none' | 'day');
	$: if (browser) prefetchDirs($selectedDirectionBin);

	// ── Map setup ────────────────────────────────────────────────────────────
	const defaultView = {
		longitude: data.user.longitude || 0,
		latitude: data.user.latitude || 0,
		zoom: data.user.zoom || 2,
		pitch: 0,
		bearing: 0
	};

	let initialViewState = browser ? getInitialViewState(defaultView) : defaultView;
	$viewStateStore = initialViewState;

	let mapContainer: HTMLDivElement;
	let map: maplibregl.Map | null = null;
	let deckOverlayComponent: DeckGLOverlay;
	let viewportManager: ViewportManager | null = null;

	$: if ($collapseMode === 'day' && $selectedTimeBin > 23) {
		selectedTimeBin.set($selectedTimeBin % 24);
	}
	// Stop play when switching modes
	$: if ($collapseMode) stopPlay();

	$: h3CellsTileUrl = (() => {
		if (!$showHeatmap) return null;
		let u = `/api/h3-cells/{z}/{x}/{y}?time_bin=${$selectedTimeBin}`;
		if ($collapseMode !== 'none') u += `&collapse=${$collapseMode}`;
		if ($selectedDirectionBin !== null) u += `&direction_bin=${$selectedDirectionBin}`;
		return u;
	})();

	$: deckLayerConfigs = [
		h3CellsTileUrl
			? {
					id: 'h3-heatmap',
					type: 'TiledH3HexagonLayer',
					visible: true,
					props: {
						data: h3CellsTileUrl,
						getFillColor: (d: any) => {
							let t: number;
							if ($colorMode === 'density') {
								t = Math.min((d.n ?? 0) / 5000, 1);
							} else if ($colorMode === 'spread') {
								t = Math.min(((d.p90 ?? 0) - (d.p50 ?? 0)) / 60, 1);
							} else {
								t = Math.min((d.p50 ?? 0) / 200, 1);
							}
							return turboColor(t);
						},
						extruded: $extruded,
						getElevation: (d: any) => d.n ?? 0,
						elevationScale: $extruded ? 1 : 0,
						opacity: 0.7,
						pickable: true,
						autoHighlight: true,
						highlightColor: [255, 255, 255, 80]
					},
					updateTriggers: {
						getFillColor: [$colorMode],
						getElevation: [],
						extruded: [$extruded],
						elevationScale: [$extruded]
					}
				}
			: null
	].filter(Boolean);

	onMount(() => {
		if (!mapContainer) return;

		const isMobile = browser && window.matchMedia('(max-width: 767px)').matches;

		map = new maplibregl.Map({
			container: mapContainer,
			style: 'https://tiles.openfreemap.org/styles/liberty',
			center: [initialViewState.longitude, initialViewState.latitude],
			zoom: initialViewState.zoom,
			pitch: initialViewState.pitch,
			bearing: initialViewState.bearing,
			attributionControl: false
		});

		if (isMobile) {
			map.addControl(new maplibregl.NavigationControl(), 'top-left');
			map.addControl(new maplibregl.ScaleControl({ maxWidth: 100, unit: 'metric' }), 'bottom-left');
			map.addControl(new maplibregl.AttributionControl({ compact: true }), 'top-left');
		} else {
			map.addControl(new maplibregl.NavigationControl(), 'top-right');
			map.addControl(new maplibregl.ScaleControl({ maxWidth: 100, unit: 'metric' }), 'bottom-left');
			map.addControl(new maplibregl.AttributionControl({ compact: false }), 'bottom-right');
		}

		viewportManager = new ViewportManager(map, initialViewState);
		setViewportManager(viewportManager);

		map.on('load', () => {
			setTimeout(() => map?.resize(), 100);
			if (prefetcher && $collapseMode !== 'all' && map) {
				const collapse = $collapseMode as 'none' | 'day';
				const maxBin = collapse === 'day' ? 23 : 167;
				const z = Math.round(map.getZoom());
				const tiles = viewportCenterTiles(map, z);
				resetLoadedBins(maxBin + 1);
				prefetcher.startWarm($selectedTimeBin, maxBin, tiles, z, collapse, $selectedDirectionBin);
				warmCollapseMode = $collapseMode;
				warmDirectionBin = $selectedDirectionBin;
			}
			// Set canvas width now that the DOM is stable
			if (progressCanvas) {
				progressCanvas.width = progressCanvas.offsetWidth || 208;
				redrawProgress();
			}
		});
		map.on('moveend', prefetchViewport);
		map.on('zoomend', prefetchViewport);
	});

	onDestroy(() => {
		stopPlay();
		if (rafId) cancelAnimationFrame(rafId);
		if (viewportWarmTimer) clearTimeout(viewportWarmTimer);
		prefetcher?.cancel();
		viewportManager?.destroy();
		viewportManager = null;
		map?.remove();
		map = null;
	});

	function handleFeatureClick(event: CustomEvent<{ feature: any; coordinate: [number, number]; layer: any }>) {
		const props = event.detail.feature?.properties ?? event.detail.feature;
		if (props) logger.debug('H3 heatmap cell clicked', props);
	}

	$: legendMin = '0';
	$: legendMax = $colorMode === 'density' ? '5000+' : $colorMode === 'spread' ? '60+ km/h range' : '200+ km/h';
	$: progressTotal = $collapseMode === 'day' ? 24 : $collapseMode === 'none' ? 168 : 0;
</script>

<div class="page-container">
	<div class="map-container" bind:this={mapContainer}>
		{#if map}
			<DeckGLOverlay
				bind:this={deckOverlayComponent}
				{map}
				layerConfigs={deckLayerConfigs}
				on:featureClick={handleFeatureClick}
			/>
		{/if}
	</div>

	<!-- Sidebar — same structure as Sidebar.svelte -->
	<div class="sidebar ui-container" style="--bar-max: 500px">
		<!-- Header bar — same height/colour as TopBar -->
		<div class="sidebar-header">
			<button class="toggle-btn" on:click={() => (panelOpen = !panelOpen)} aria-label="Toggle panel">
				<span class="material-icons">{panelOpen ? 'expand_less' : 'expand_more'}</span>
			</button>
			<span class="sidebar-title">H3 Heatmap</span>
			{#if prefetchingCount > 0}
				<span class="prefetch-dot" title="{prefetchingCount} tiles loading"></span>
			{/if}
		</div>

		<!-- Scrollable panel content -->
		{#if panelOpen}
		<div class="panel-container">
			<label class="control-row">
				<input type="checkbox" bind:checked={$showHeatmap} />
				<span>Show layer</span>
			</label>

			{#if $showHeatmap}
				<!-- Collapse mode -->
				<div class="control-section">
					<div class="btn-group">
						<button class="btn" class:active={$collapseMode === 'none'} on:click={() => collapseMode.set('none')} title="Each hour of each day (168 bins)">168h</button>
						<button class="btn" class:active={$collapseMode === 'day'}  on:click={() => collapseMode.set('day')}  title="Average across all days per hour">24h avg</button>
						<button class="btn" class:active={$collapseMode === 'all'}  on:click={() => collapseMode.set('all')}  title="All time — total aggregate">All</button>
					</div>
				</div>

				<!-- Time slider with integrated cache bar (hidden in 'all' mode) -->
				{#if $collapseMode !== 'all'}
					<div class="control-section">
						<div class="time-row">
							<span class="section-label">Time: <span class="value-label">{timeBinLabel($selectedTimeBin, $collapseMode)}</span></span>
							<button
								class="play-btn"
								class:playing
								on:click={togglePlay}
								title={playing ? 'Pause' : 'Play through time bins'}
							>
								{#if playing}⏸{:else}▶{/if}
							</button>
						</div>
						<!-- Canvas is the track background; native input sits on top -->
						<div class="slider-wrap">
							<canvas
								bind:this={progressCanvas}
								width={208}
								height={14}
								class="track-canvas"
							></canvas>
							<input
								type="range"
								min="0"
								max={$collapseMode === 'day' ? 23 : 167}
								bind:value={$selectedTimeBin}
								class="track-input"
							/>
						</div>
						<div class="cache-label">
							{loadedCount} / {progressTotal} bins cached
						</div>
					</div>
				{/if}

				<!-- Color mode -->
				<div class="control-section">
					<div class="section-label">Color</div>
					<div class="btn-group">
						<button class="btn" class:active={$colorMode === 'speed'}   on:click={() => colorMode.set('speed')}>Speed P50</button>
						<button class="btn" class:active={$colorMode === 'spread'}  on:click={() => colorMode.set('spread')} title="P90−P50: speed inconsistency">Spread</button>
						<button class="btn" class:active={$colorMode === 'density'} on:click={() => colorMode.set('density')}>Density</button>
					</div>
				</div>

				<!-- Extrusion -->
				<label class="control-row">
					<input type="checkbox" bind:checked={$extruded} />
					<span>3D extrusion</span>
				</label>

				<!-- Direction joystick -->
				<div class="control-section">
					<div class="section-label">Direction</div>
					<div class="joystick-wrap">
						<H3DirectionJoystick
							value={$selectedDirectionBin}
							on:change={(e) => selectedDirectionBin.set(e.detail.bin)}
						/>
					</div>
				</div>

				<!-- Legend -->
				<div class="control-section">
					<div class="legend">
						<div
							class="legend-bar"
							style="background: linear-gradient(to right,
		              rgb(48,18,59), rgb(49,151,223), rgb(89,231,121),
		              rgb(248,197,38), rgb(237,60,15), rgb(122,4,3))"
						></div>
						<div class="legend-labels">
							<span>{legendMin}</span>
							<span>{legendMax}</span>
						</div>
					</div>
				</div>
			{/if}
		</div>
		{/if}

		<!-- Bottom navigation — same component as map page -->
		<BottomMenu routing={false} />
	</div>
</div>

<style>
	:global(body) { margin: 0; padding: 0; }

	.page-container { position: absolute; inset: 0; overflow: hidden; }
	.map-container  { position: absolute; inset: 0; }

	/* ── Sidebar chrome — mirrors Sidebar.svelte ── */
	.ui-container {
		z-index: 1000;
		position: absolute;
		top: 0;
		left: 0;
		right: 0;
		bottom: 0;
		display: flex;
		flex-direction: column;
		pointer-events: none;
	}
	.ui-container > :global(*) { pointer-events: auto; }

	.sidebar {
		pointer-events: none;
		width: 100%;
		height: 100%;
		display: flex;
		flex-direction: column;
		background: transparent;
		color: #eee;
	}

	/* Desktop: fixed-width column matching Sidebar.svelte exactly */
	@media (min-width: 1024px) {
		.sidebar {
			width: 400px;
			position: absolute;
			left: 40px;
			top: 30px;
			bottom: 30px;
			height: calc(100vh - 60px);
			border-radius: 12px;
			overflow: hidden;
			pointer-events: auto;
		}
	}

	.sidebar-header {
		background-color: #2a2a2a;
		border-bottom: 1px solid #374151;
		height: 56px;
		display: flex;
		align-items: center;
		padding: 0 16px;
		flex-shrink: 0;
		pointer-events: auto;
	}

	.toggle-btn {
		background: none;
		border: none;
		color: #eee;
		padding: 8px;
		display: flex;
		align-items: center;
		justify-content: center;
		cursor: pointer;
		border-radius: 4px;
		flex-shrink: 0;
		/* Only show on mobile; on desktop the panel is always open */
		display: none;
	}
	.toggle-btn .material-icons { font-size: 24px; }

	@media (max-width: 1023px) {
		.toggle-btn { display: flex; }
	}

	.sidebar-title {
		font-weight: 700;
		font-size: 1em;
		flex: 1;
	}

	.prefetch-dot {
		display: inline-block;
		width: 7px;
		height: 7px;
		border-radius: 50%;
		background: #4a90e2;
		flex-shrink: 0;
		animation: pulse 1s ease-in-out infinite;
	}
	@keyframes pulse {
		0%, 100% { opacity: 1; }
		50%       { opacity: 0.25; }
	}

	.panel-container {
		background-color: #1e1e1e;
		flex: 1;
		overflow-y: auto;
		padding: 12px 16px;
		pointer-events: auto;
	}

	/* ── Controls ── */
	.control-row {
		display: flex;
		align-items: center;
		gap: 8px;
		margin-bottom: 8px;
		cursor: pointer;
	}
	.control-row input[type='checkbox'] { accent-color: #4a90e2; }

	.control-section { margin-bottom: 10px; }

	.section-label { font-size: 0.85em; color: #aaa; margin-bottom: 4px; display: block; }
	.value-label   { color: #eee; font-weight: 600; }

	.time-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		margin-bottom: 5px;
	}
	.time-row .section-label { margin-bottom: 0; }

	/* Play button */
	.play-btn {
		background: #333;
		border: 1px solid #555;
		border-radius: 4px;
		color: #ccc;
		cursor: pointer;
		font-size: 11px;
		padding: 2px 7px;
		line-height: 1.4;
		transition: background 0.15s;
		flex-shrink: 0;
	}
	.play-btn:hover { background: #444; }
	.play-btn.playing { background: #4a90e2; color: #fff; border-color: #4a90e2; }

	/* Combined slider + cache progress bar */
	.slider-wrap {
		position: relative;
		height: 22px;
		display: flex;
		align-items: center;
	}

	.track-canvas {
		position: absolute;
		left: 0;
		top: 50%;
		transform: translateY(-50%);
		width: 100%;
		height: 14px;
		border-radius: 4px;
		pointer-events: none;
	}

	.track-input {
		position: relative;
		width: 100%;
		z-index: 1;
		-webkit-appearance: none;
		appearance: none;
		background: transparent;
		height: 22px;
		margin: 0;
		cursor: pointer;
	}
	.track-input::-webkit-slider-runnable-track {
		background: transparent;
		height: 14px;
	}
	.track-input::-moz-range-track {
		background: transparent;
		height: 14px;
		border: none;
	}
	.track-input::-webkit-slider-thumb {
		-webkit-appearance: none;
		width: 16px;
		height: 16px;
		border-radius: 50%;
		background: #ffffff;
		box-shadow: 0 1px 4px rgba(0, 0, 0, 0.6);
		cursor: pointer;
		margin-top: -1px;
	}
	.track-input::-moz-range-thumb {
		width: 16px;
		height: 16px;
		border-radius: 50%;
		background: #ffffff;
		box-shadow: 0 1px 4px rgba(0, 0, 0, 0.6);
		cursor: pointer;
		border: none;
	}

	.cache-label {
		font-size: 10px;
		color: #555;
		text-align: right;
		margin-top: 2px;
	}

	.btn-group { display: flex; gap: 4px; }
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
	.btn.active { background: #4a90e2; color: #fff; border-color: #4a90e2; }
	.btn:hover:not(.active) { background: #333; }

	.joystick-wrap { display: flex; justify-content: center; }

	.legend     { margin-top: 4px; }
	.legend-bar { height: 10px; border-radius: 3px; width: 100%; }
	.legend-labels {
		display: flex;
		justify-content: space-between;
		font-size: 10px;
		color: #888;
		margin-top: 2px;
	}

	:global(.maplibregl-canvas) { outline: none; }
</style>
