<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import maplibregl from 'maplibre-gl';
	import { browser } from '$app/environment';
	import DeckGLOverlay from '$lib/components/map/DeckGLOverlay.svelte';
	import TopBar from '$lib/components/TopBar.svelte';
	import { turboColor } from '$lib/utils/colormap';
	import 'maplibre-gl/dist/maplibre-gl.css';

	interface PageData {
		user: any;
		mapDefaults?: { latitude: number | null; longitude: number | null; zoom: number | null };
	}
	export let data: PageData;

	// ── State ────────────────────────────────────────────────────────────────────
	let origin: { lat: number; lon: number } | null = null;
	let maxMinutes = 20;
	let cells: Array<{ h3_index: string; minutes: number }> = [];
	let loading = false;
	let fetchError: string | null = null;
	let resultStats: { cell_count: number; elapsed_ms: number } | null = null;
	let panelOpen = true;

	// ── Map ──────────────────────────────────────────────────────────────────────
	const SAFE_DEFAULT = { longitude: 8.54, latitude: 47.378, zoom: 10 };
	const defaultView = {
		longitude: data.mapDefaults?.longitude ?? SAFE_DEFAULT.longitude,
		latitude:  data.mapDefaults?.latitude  ?? SAFE_DEFAULT.latitude,
		zoom:      data.mapDefaults?.zoom      ?? SAFE_DEFAULT.zoom,
	};

	let mapContainer: HTMLDivElement;
	let map: maplibregl.Map | null = null;
	let marker: maplibregl.Marker | null = null;

	// ── Fetch ─────────────────────────────────────────────────────────────────────
	let debounceTimer: ReturnType<typeof setTimeout> | null = null;

	function scheduleRefetch() {
		if (!origin) return;
		if (debounceTimer) clearTimeout(debounceTimer);
		debounceTimer = setTimeout(doFetch, 300);
	}

	async function doFetch() {
		if (!origin) return;
		loading = true;
		fetchError = null;
		try {
			const res = await fetch(
				`/api/reachability?lat=${origin.lat}&lon=${origin.lon}&minutes=${maxMinutes}`
			);
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error(err.error ?? `HTTP ${res.status}`);
			}
			const payload = await res.json();
			cells       = payload.cells ?? [];
			resultStats = { cell_count: payload.cell_count, elapsed_ms: payload.elapsed_ms };
		} catch (e: any) {
			fetchError = e.message;
			cells      = [];
			resultStats = null;
		} finally {
			loading = false;
		}
	}

	// Refetch whenever maxMinutes changes and we have an origin
	$: if (browser && origin) { maxMinutes; scheduleRefetch(); }

	// ── DeckGL layer config ───────────────────────────────────────────────────────
	$: deckLayerConfigs = cells.length > 0
		? [{
				id:      'reachability',
				type:    'H3HexagonLayer',
				visible: true,
				props: {
					data:           cells,
					getHexagon:     (d: any) => d.h3_index,
					getFillColor:   (d: any) => turboColor(d.minutes / maxMinutes),
					extruded:       false,
					coverage:       0.85,
					opacity:        0.75,
					pickable:       true,
					autoHighlight:  true,
					highlightColor: [255, 255, 255, 80],
				},
				updateTriggers: { getFillColor: [maxMinutes] },
			}]
		: [];

	// ── Lifecycle ─────────────────────────────────────────────────────────────────
	onMount(() => {
		if (!mapContainer) return;

		map = new maplibregl.Map({
			container:          mapContainer,
			style:              'https://tiles.openfreemap.org/styles/liberty',
			center:             [defaultView.longitude, defaultView.latitude],
			zoom:               defaultView.zoom,
			attributionControl: false,
		});

		map.addControl(new maplibregl.NavigationControl(),            'top-right');
		map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');
		map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');

		map.on('load', () => map?.resize());

		map.on('click', (e) => {
			origin = { lat: e.lngLat.lat, lon: e.lngLat.lng };

			// Move or create marker
			if (marker) {
				marker.setLngLat([origin.lon, origin.lat]);
			} else {
				marker = new maplibregl.Marker({ color: '#ff4444' })
					.setLngLat([origin.lon, origin.lat])
					.addTo(map!);
			}
		});
	});

	onDestroy(() => {
		if (debounceTimer) clearTimeout(debounceTimer);
		marker?.remove();
		map?.remove();
		map = null;
	});
</script>

<div class="page-container">
	<div class="map-container" bind:this={mapContainer}>
		{#if map}
			<DeckGLOverlay {map} layerConfigs={deckLayerConfigs} />
		{/if}
	</div>

	<div class="sidebar ui-container">
		<div class="sidebar-header">
			<TopBar
				leftIcon="directions_car"
				rightIcon="tune"
				on:toggleDevices={() => { panelOpen = !panelOpen; }}
			/>
		</div>

		{#if panelOpen}
			<div class="panel-container">
				<!-- Instruction -->
				{#if !origin}
					<p class="hint">Click anywhere on the map to calculate reachable area.</p>
				{/if}

				<!-- Minutes slider -->
				<div class="control-section">
					<div class="section-label">Time budget: <strong>{maxMinutes} min</strong></div>
					<input
						type="range"
						min="5"
						max="60"
						step="5"
						bind:value={maxMinutes}
						class="slider"
					/>
					<div class="slider-ticks">
						<span>5</span><span>30</span><span>60</span>
					</div>
				</div>

				<!-- Status -->
				<div class="control-section">
					{#if loading}
						<div class="status-row">
							<span class="spinner"></span>
							<span class="status-text">Computing…</span>
						</div>
					{:else if fetchError}
						<div class="status-error">{fetchError}</div>
					{:else if resultStats}
						<div class="status-ok">
							<span>{resultStats.cell_count} cells</span>
							<span class="muted">{resultStats.elapsed_ms} ms</span>
						</div>
					{/if}
				</div>

				<!-- Legend -->
				{#if cells.length > 0}
					<div class="control-section">
						<div class="section-label">Travel time</div>
						<div class="legend-bar"></div>
						<div class="legend-labels">
							<span>0 min</span>
							<span>{maxMinutes} min</span>
						</div>
					</div>
				{/if}

				<!-- Note -->
				<p class="note">
					H3 res-10 flood fill (~114 m cells). Only expands into cells with
					historical GPS data — no data = wall.
				</p>
			</div>
		{/if}

	</div>
</div>

<style>
	:global(body) { margin: 0; padding: 0; }

	.page-container { position: absolute; inset: 0; overflow: hidden; }
	.map-container  { position: absolute; inset: 0; }

	/* ── Sidebar ── */
	.ui-container {
		z-index: 1000;
		position: absolute;
		top: 0; left: 0; right: 0; bottom: 0;
		display: flex;
		flex-direction: column;
		pointer-events: none;
		color: #eee;
	}
	.ui-container > :global(*) { pointer-events: auto; }

	@media (min-width: 1024px) {
		.ui-container {
			width: 360px;
			left: 40px;
			top: 30px;
			bottom: 30px;
			right: auto;
			height: calc(100vh - 60px);
			border-radius: 12px;
			overflow: hidden;
			pointer-events: auto;
		}
	}

	.sidebar-header {
		border-bottom: 1px solid #374151;
		background-color: #2a2a2a;
		flex-shrink: 0;
	}
	.sidebar-header :global(.top-bar) {
		background-color: #2a2a2a;
		max-width: 100%;
	}

	.panel-container {
		background-color: #1e1e1e;
		flex: 1;
		overflow-y: auto;
		padding: 12px 16px;
	}

	/* ── Controls ── */
	.control-section { margin-bottom: 14px; }

	.section-label {
		font-size: 0.85em;
		color: #aaa;
		margin-bottom: 6px;
		display: block;
	}
	.section-label strong { color: #eee; }

	.slider {
		width: 100%;
		accent-color: #4a90e2;
		cursor: pointer;
	}

	.slider-ticks {
		display: flex;
		justify-content: space-between;
		font-size: 10px;
		color: #666;
		margin-top: 2px;
	}

	.hint {
		font-size: 12px;
		color: #888;
		margin: 0 0 14px;
		line-height: 1.5;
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
		width: 12px; height: 12px;
		border: 2px solid #555;
		border-top-color: #4a90e2;
		border-radius: 50%;
		animation: spin 0.7s linear infinite;
	}
	@keyframes spin { to { transform: rotate(360deg); } }

	.status-ok {
		display: flex;
		justify-content: space-between;
		font-size: 12px;
		color: #ccc;
	}
	.muted { color: #666; }

	.status-error {
		font-size: 12px;
		color: #f87171;
	}

	/* ── Legend ── */
	.legend-bar {
		height: 10px;
		border-radius: 3px;
		background: linear-gradient(to right,
			rgb(48,18,59), rgb(49,151,223), rgb(89,231,121),
			rgb(248,197,38), rgb(237,60,15), rgb(122,4,3));
	}
	.legend-labels {
		display: flex;
		justify-content: space-between;
		font-size: 10px;
		color: #888;
		margin-top: 2px;
	}

	/* ── Footer note ── */
	.note {
		font-size: 10px;
		color: #555;
		line-height: 1.5;
		margin: 8px 0 0;
	}
</style>
