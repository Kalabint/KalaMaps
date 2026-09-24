<script lang="ts">
	import { onDestroy } from 'svelte';
	import maplibregl from 'maplibre-gl';
	import { browser } from '$app/environment';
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
	import type { SessionUser } from '$lib/types';

	interface ReachabilityCell {
		h3_index: string;
		minutes: number;
	}

	interface PageData {
		user: SessionUser;
		mapDefaults: { latitude: number; longitude: number; zoom: number };
	}
	export let data: PageData;

	// ── Tool menu (see stats/tools.ts) ───────────────────────────────────────────
	const TOOL = STATS_TOOLS.find((t) => t.href === '/statistics/travel-time')!;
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
	let origin: { lat: number; lon: number } | null = null;
	let maxMinutes = 20;
	let cells: ReachabilityCell[] = [];
	let loading = false;
	let fetchError: string | null = null;
	let resultStats: { cell_count: number; elapsed_ms: number } | null = null;
	let panelOpen = true;

	// ── Map ──────────────────────────────────────────────────────────────────────
	// Same camera-continuity rule as map/heatmap: last in-session view wins over
	// the configured default (this page has no ViewportManager, so its own moves
	// aren't recorded — it only inherits).
	const initialViewState = getInitialViewState({
		longitude: data.mapDefaults.longitude,
		latitude: data.mapDefaults.latitude,
		zoom: data.mapDefaults.zoom,
		pitch: 0,
		bearing: 0
	});

	let marker: maplibregl.Marker | null = null;

	function setupMap(m: maplibregl.Map) {
		m.on('click', (e) => {
			origin = { lat: e.lngLat.lat, lon: e.lngLat.lng };
			if (marker) {
				marker.setLngLat([origin.lon, origin.lat]);
			} else {
				marker = new maplibregl.Marker({ color: '#ff4444' })
					.setLngLat([origin.lon, origin.lat])
					.addTo(m);
			}
		});
	}

	onDestroy(() => {
		if (debounceTimer) clearTimeout(debounceTimer);
		inflight?.abort();
		marker?.remove();
	});

	// ── Fetch ─────────────────────────────────────────────────────────────────────
	// A flood for N minutes CONTAINS every smaller radius (each cell carries its
	// cost), so only a LARGER radius or a new origin needs the API — smaller ones
	// filter the cached superset client-side.
	let debounceTimer: ReturnType<typeof setTimeout> | null = null;
	// The in-flight reachability request. Each new fetch aborts it: a newer origin
	// or budget makes its result stale, and the flood is expensive, so cancel rather
	// than let clicks pile requests onto the (serial) fuposta service. The abort
	// propagates through the proxy to the upstream, so the queue actually drains.
	let inflight: AbortController | null = null;
	let fetched: {
		lat: number;
		lon: number;
		minutes: number;
		cells: ReachabilityCell[];
		elapsedMs: number;
	} | null = null;

	function applyFromCache(): boolean {
		if (!origin || !fetched) return false;
		if (fetched.lat !== origin.lat || fetched.lon !== origin.lon) return false;
		if (maxMinutes > fetched.minutes) return false;
		cells =
			maxMinutes === fetched.minutes
				? fetched.cells
				: fetched.cells.filter((c) => c.minutes <= maxMinutes);
		resultStats = {
			cell_count: cells.length,
			elapsed_ms: maxMinutes === fetched.minutes ? fetched.elapsedMs : 0
		};
		return true;
	}

	function scheduleRefetch() {
		if (!origin) return;
		if (debounceTimer) clearTimeout(debounceTimer);
		if (applyFromCache()) return;
		debounceTimer = setTimeout(doFetch, 300);
	}

	async function doFetch() {
		if (!origin) return;
		const target = { lat: origin.lat, lon: origin.lon, minutes: maxMinutes };
		// Supersede any request still in flight — its answer is for a stale point/budget.
		inflight?.abort();
		const ctrl = new AbortController();
		inflight = ctrl;
		loading = true;
		fetchError = null;
		try {
			const res = await fetch(
				`/api/reachability?lat=${target.lat}&lon=${target.lon}&minutes=${target.minutes}`,
				{ signal: ctrl.signal }
			);
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error(err.error ?? `HTTP ${res.status}`);
			}
			const payload = await res.json();
			fetched = {
				...target,
				cells: payload.cells ?? [],
				elapsedMs: payload.elapsed_ms
			};
			// Params may have moved while in flight; cache-miss reschedules.
			if (!applyFromCache()) scheduleRefetch();
		} catch (e) {
			if (ctrl.signal.aborted) return; // superseded — the newer request owns the UI
			fetchError = e instanceof Error ? e.message : String(e);
			cells = [];
			resultStats = null;
		} finally {
			// Only the current request clears the spinner; a superseded one leaves
			// loading=true for its successor, so the UI never flickers to idle.
			if (inflight === ctrl) {
				inflight = null;
				loading = false;
			}
		}
	}

	$: if (browser && origin) {
		// Touch reactive dep so Svelte re-runs this block when it changes.
		// eslint-disable-next-line @typescript-eslint/no-unused-expressions
		maxMinutes;
		scheduleRefetch();
	}

	// ── DeckGL layer config ───────────────────────────────────────────────────────
	$: deckLayerConfigs =
		cells.length > 0
			? [
					{
						id: 'reachability',
						type: 'H3HexagonLayer',
						visible: true,
						props: {
							data: cells,
							getHexagon: (d: ReachabilityCell) => d.h3_index,
							getFillColor: (d: ReachabilityCell) => turboColor(d.minutes / maxMinutes),
							extruded: false,
							coverage: 0.85,
							opacity: 0.75,
							pickable: true,
							autoHighlight: true,
							highlightColor: [255, 255, 255, 80]
						},
						updateTriggers: { getFillColor: [maxMinutes] }
					}
				]
			: [];
</script>

<svelte:head>
	<title>KalaMaps - Statistics · Travel time</title>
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
				leftIcon="directions_car"
				leftTitle="Travel-time settings"
				rightIcon={null}
				on:toggleDevices={() => {
					panelOpen = !panelOpen;
				}}
			/>
		{/snippet}

		{#snippet panel()}
			{#if !origin}
				<p class="hint">Click anywhere on the map to calculate reachable area.</p>
			{/if}

			<div class="control-section">
				<div class="section-label">Time budget: <strong>{maxMinutes} min</strong></div>
				<input type="range" min="5" max="60" step="5" bind:value={maxMinutes} class="slider" />
				<div class="slider-ticks">
					<span>5</span><span>30</span><span>60</span>
				</div>
			</div>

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

			<p class="note">
				H3 res-10 flood fill (~114 m cells). Only expands into cells with historical GPS data — no
				data = wall.
			</p>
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
	.section-label strong {
		color: #eee;
	}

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

	/* ── Legend ── */
	.legend-bar {
		height: 10px;
		border-radius: 3px;
		background: linear-gradient(
			to right,
			rgb(48, 18, 59),
			rgb(49, 151, 223),
			rgb(89, 231, 121),
			rgb(248, 197, 38),
			rgb(237, 60, 15),
			rgb(122, 4, 3)
		);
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
