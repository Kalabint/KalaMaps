<!-- H3 Stats Heatmap page -->
<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import maplibregl from 'maplibre-gl';
	import { viewStateStore } from '$lib/stores/viewState';
	import { updateURL, getInitialViewState } from '$lib/utils/viewStateUrl';
	import { browser } from '$app/environment';
	import DeckGLOverlay from '$lib/components/map/DeckGLOverlay.svelte';
	import { ViewportManager } from '$lib/utils/viewport/ViewportManager';
	import { setViewportManager } from '$lib/utils/live/deviceFollower';
	import { logger } from '$lib/logger';
	import 'maplibre-gl/dist/maplibre-gl.css';

	import {
		selectedTimeBin,
		selectedDirectionBin,
		colorMode,
		extruded,
		showHeatmap,
		angleToBin
	} from '$lib/stores/h3HeatmapStore';

	interface PageData {
		user: any;
	}
	export let data: PageData;

	// ── Turbo colormap LUT (11 stops, linearly interpolated) ──────────────────
	// Source: Turbo, An Improved Rainbow Colormap for Visualization (Google, 2019)
	const TURBO: [number, number, number][] = [
		[48, 18, 59],
		[67, 89, 188],
		[49, 151, 223],
		[26, 204, 183],
		[89, 231, 121],
		[186, 247, 53],
		[248, 197, 38],
		[250, 128, 22],
		[237, 60, 15],
		[185, 15, 5],
		[122, 4, 3]
	];

	function turboColor(t: number, alpha = 200): [number, number, number, number] {
		const clamped = Math.max(0, Math.min(0.9999, t)) * (TURBO.length - 1);
		const lo = Math.floor(clamped);
		const hi = lo + 1;
		const f = clamped - lo;
		const a = TURBO[lo];
		const b = TURBO[hi];
		return [
			Math.round(a[0] + (b[0] - a[0]) * f),
			Math.round(a[1] + (b[1] - a[1]) * f),
			Math.round(a[2] + (b[2] - a[2]) * f),
			alpha
		];
	}

	// ── Time label helper ────────────────────────────────────────────────────
	const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
	function timeBinLabel(bin: number): string {
		return `${DAYS[Math.floor(bin / 24)]} ${String(bin % 24).padStart(2, '0')}:00`;
	}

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
	let currentZoom = initialViewState.zoom;

	// ── Compass direction grid ───────────────────────────────────────────────
	// 3×3 grid: NW N NE / W ⊙ E / SW S SE
	const COMPASS_GRID: Array<{ label: string; angle: number | null }> = [
		{ label: 'NW', angle: 315 },
		{ label: 'N', angle: 0 },
		{ label: 'NE', angle: 45 },
		{ label: 'W', angle: 270 },
		{ label: '⊙', angle: null },
		{ label: 'E', angle: 90 },
		{ label: 'SW', angle: 225 },
		{ label: 'S', angle: 180 },
		{ label: 'SE', angle: 135 }
	];

	function selectDirection(angle: number | null) {
		selectedDirectionBin.set(angle !== null ? angleToBin(angle) : null);
	}

	// ── Reactive: heatmap URL rebuilds whenever time_bin or direction_bin changes ──
	// When the URL changes the MVTLayer re-fetches all tiles automatically.
	$: heatmapTileUrl = (() => {
		if (!$showHeatmap) return null;
		let u = `/api/h3-heatmap/{z}/{x}/{y}.mvt?time_bin=${$selectedTimeBin}`;
		if ($selectedDirectionBin !== null) u += `&direction_bin=${$selectedDirectionBin}`;
		return u;
	})();

	// ── Reactive layer configs ───────────────────────────────────────────────
	$: deckLayerConfigs = [
		heatmapTileUrl
			? {
					id: 'h3-heatmap',
					type: 'MVTLayer',
					visible: true,
					props: {
						data: heatmapTileUrl,
						// Color by density (n) or speed median (p50) via Turbo ramp
						getFillColor: (f: any) => {
							const props = f.properties ?? {};
							const t =
								$colorMode === 'density'
									? Math.min((props.n ?? 0) / 5000, 1)
									: Math.min((props.p50 ?? 0) / 130, 1);
							return turboColor(t);
						},
						extruded: $extruded,
						getElevation: (f: any) => f.properties?.n ?? 0,
						elevationScale: $extruded ? 1 : 0,
						opacity: 0.7,
						pickable: true,
						autoHighlight: true,
						highlightColor: [255, 255, 255, 80]
					},
					updateTriggers: {
						getFillColor: [$colorMode],
						getElevation: []
					}
				}
			: null
	].filter(Boolean);

	// ── Map lifecycle ────────────────────────────────────────────────────────
	onMount(() => {
		if (!mapContainer) return;

		map = new maplibregl.Map({
			container: mapContainer,
			style: 'https://tiles.openfreemap.org/styles/liberty',
			center: [initialViewState.longitude, initialViewState.latitude],
			zoom: initialViewState.zoom,
			pitch: initialViewState.pitch,
			bearing: initialViewState.bearing,
			attributionControl: false
		});

		map.addControl(new maplibregl.NavigationControl(), 'top-right');
		map.addControl(new maplibregl.ScaleControl({ maxWidth: 100, unit: 'metric' }), 'bottom-left');
		map.addControl(new maplibregl.AttributionControl({ compact: false }), 'bottom-right');

		viewportManager = new ViewportManager(map, initialViewState);
		setViewportManager(viewportManager);

		map.on('load', () => {
			setTimeout(() => map?.resize(), 100);
		});

		map.on('zoom', () => {
			currentZoom = map?.getZoom() ?? currentZoom;
		});
	});

	onDestroy(() => {
		viewportManager?.destroy();
		viewportManager = null;
		map?.remove();
		map = null;
	});

	function handleFeatureClick(
		event: CustomEvent<{ feature: any; coordinate: [number, number]; layer: any }>
	) {
		const props = event.detail.feature?.properties;
		if (props) {
			logger.debug('H3 heatmap cell clicked', props);
		}
	}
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

	<!-- Control Panel -->
	<div class="control-panel">
		<h3 class="panel-title">H3 Heatmap</h3>

		<!-- Show/hide toggle -->
		<label class="control-row">
			<input type="checkbox" bind:checked={$showHeatmap} />
			<span>Show layer</span>
		</label>

		{#if $showHeatmap}
			<!-- Hour-of-week slider -->
			<div class="control-section">
				<div class="section-label">
					Time: <span class="value-label">{timeBinLabel($selectedTimeBin)}</span>
				</div>
				<input
					type="range"
					min="0"
					max="167"
					bind:value={$selectedTimeBin}
					class="slider"
				/>
			</div>

			<!-- Color mode toggle -->
			<div class="control-section">
				<div class="section-label">Color</div>
				<div class="btn-group">
					<button
						class="btn"
						class:active={$colorMode === 'density'}
						on:click={() => colorMode.set('density')}
					>
						Density
					</button>
					<button
						class="btn"
						class:active={$colorMode === 'speed'}
						on:click={() => colorMode.set('speed')}
					>
						Speed P50
					</button>
				</div>
			</div>

			<!-- Extrusion toggle -->
			<label class="control-row">
				<input type="checkbox" bind:checked={$extruded} />
				<span>3D extrusion</span>
			</label>

			<!-- Direction compass -->
			<div class="control-section">
				<div class="section-label">Direction</div>
				<div class="compass-grid">
					{#each COMPASS_GRID as cell}
						<button
							class="compass-btn"
							class:active={cell.angle === null
								? $selectedDirectionBin === null
								: angleToBin(cell.angle) === $selectedDirectionBin}
							on:click={() => selectDirection(cell.angle)}
							title={cell.angle !== null ? `${cell.label} (~${cell.angle}°)` : 'All directions'}
						>
							{cell.label}
						</button>
					{/each}
				</div>
			</div>

			<!-- Colour scale legend -->
			<div class="control-section">
				<div class="legend">
					<div
						class="legend-bar"
						style="background: linear-gradient(to right,
              rgb(48,18,59), rgb(49,151,223), rgb(89,231,121),
              rgb(248,197,38), rgb(237,60,15), rgb(122,4,3))"
					></div>
					<div class="legend-labels">
						<span>{$colorMode === 'density' ? '0' : '0 km/h'}</span>
						<span>{$colorMode === 'density' ? '5000+' : '130+ km/h'}</span>
					</div>
				</div>
			</div>
		{/if}
	</div>
</div>

<style>
	:global(body) {
		margin: 0;
		padding: 0;
	}

	.page-container {
		position: absolute;
		inset: 0;
		overflow: hidden;
	}

	.map-container {
		position: absolute;
		inset: 0;
	}

	.control-panel {
		position: absolute;
		top: 10px;
		left: 10px;
		background: rgba(20, 20, 20, 0.88);
		color: #eee;
		padding: 12px 14px;
		border-radius: 8px;
		box-shadow: 0 2px 8px rgba(0, 0, 0, 0.4);
		z-index: 10;
		width: 210px;
		font-family: sans-serif;
		font-size: 13px;
	}

	.panel-title {
		margin: 0 0 10px;
		font-size: 1em;
		font-weight: 700;
		border-bottom: 1px solid #444;
		padding-bottom: 6px;
	}

	.control-row {
		display: flex;
		align-items: center;
		gap: 8px;
		margin-bottom: 8px;
		cursor: pointer;
	}

	.control-row input[type='checkbox'] {
		accent-color: #4a90e2;
	}

	.control-section {
		margin-bottom: 10px;
	}

	.section-label {
		font-size: 0.85em;
		color: #aaa;
		margin-bottom: 4px;
	}

	.value-label {
		color: #eee;
		font-weight: 600;
	}

	.slider {
		width: 100%;
		accent-color: #4a90e2;
	}

	/* Two-button toggle */
	.btn-group {
		display: flex;
		gap: 4px;
	}

	.btn {
		flex: 1;
		padding: 4px 0;
		background: #333;
		color: #ccc;
		border: 1px solid #555;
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

	.btn:hover:not(.active) {
		background: #444;
	}

	/* 3×3 compass grid */
	.compass-grid {
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		gap: 3px;
	}

	.compass-btn {
		padding: 5px 0;
		background: #333;
		color: #ccc;
		border: 1px solid #555;
		border-radius: 3px;
		cursor: pointer;
		font-size: 11px;
		text-align: center;
		transition: background 0.15s;
	}

	.compass-btn.active {
		background: #4a90e2;
		color: #fff;
		border-color: #4a90e2;
	}

	.compass-btn:hover:not(.active) {
		background: #444;
	}

	/* Colour legend */
	.legend {
		margin-top: 4px;
	}

	.legend-bar {
		height: 10px;
		border-radius: 3px;
		width: 100%;
	}

	.legend-labels {
		display: flex;
		justify-content: space-between;
		font-size: 10px;
		color: #888;
		margin-top: 2px;
	}

	:global(.maplibregl-canvas) {
		outline: none;
	}
</style>
