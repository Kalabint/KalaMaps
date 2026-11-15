<!-- Main Map Interface component -->
<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { beforeNavigate } from '$app/navigation';
	import { page } from '$app/stores';

	import { get } from 'svelte/store';
	import maplibregl from 'maplibre-gl';
	import { viewStateStore } from '$lib/stores/viewState';
	import { getInitialViewState, flushViewStateToUrl } from '$lib/utils/viewStateUrl';
	import { linkedTrip, urlSlice } from '$lib/utils/urlState';
	import type { ViewportManager } from '$lib/utils/viewport/ViewportManager';
	import { browser } from '$app/environment';
	import MapWorkspace from '$lib/components/map/MapWorkspace.svelte';
	import VehicleGauges from '$lib/components/map/VehicleGauges.svelte';
	import FuturePositionStats from '$lib/components/map/FuturePositionStats.svelte';
	import { fupostaVisible, showDisabledDevices } from '$lib/stores/ui';
	import {
		clearPointRoute,
		destroyPointRoute,
		pointRouteError,
		pointRouteLoading,
		pointRoutePath,
		pointRouteStats,
		selectPointRoute,
		type PointRouteStats,
		type TrackPoint
	} from '$lib/stores/pointRoute';
	import RouteEtaOverlay from '$lib/components/map/RouteEtaOverlay.svelte';
	import DriveChart, { driveSeries, nearestIndex } from '$lib/components/stats/DriveChart.svelte';
	import { markerLayer } from '$lib/utils/mapMarker';

	import { subYears } from 'date-fns';

	// *** Live Data Imports ***
	import { followDevice } from '$lib/stores/shared';
	import type { SessionUser } from '$lib/types';

	import { selectedDevices } from '$lib/stores/devices';
	import { USER_PREFS_DEFAULTS } from '$lib/userPrefs';

	// Define structure matching the layout load return
	interface FrontendDevice {
		serverId: string;
		id: number;
		name: string;
		disabled: boolean;
	}

	interface PageData {
		user: SessionUser;
		authorizedDevices?: FrontendDevice[]; // Updated property name and type
		serverNames?: Record<string, string>;
		mapDefaults: { latitude: number; longitude: number; zoom: number };
	}

	export let data: PageData;

	// The one device list every map surface consumes (sidebar, search, selection,
	// live layer seeding). Filtering HERE is what makes the pref total: a device
	// absent from this list exists nowhere on the page.
	$: hideDisabledPref = (data.user?.prefs ?? USER_PREFS_DEFAULTS).hideDisabledDevices;
	$: visibleDevices = (data.authorizedDevices ?? []).filter(
		(d) => !hideDisabledPref || $showDisabledDevices || !d.disabled
	);
	// Drives the panel's "Show all devices" checkbox; counts what the pref COULD
	// hide (not what is hidden right now), so the control survives its own toggle.
	$: disabledCount = hideDisabledPref
		? (data.authorizedDevices ?? []).filter((d) => d.disabled).length
		: 0;

	// deviceData follows visibleDevices inside MapWorkspace; a re-hide also has to
	// drop the selection the peek picked up.
	let prevShowDisabled = false;
	$: if (browser && $showDisabledDevices !== prevShowDisabled) {
		prevShowDisabled = $showDisabledDevices;
		if (!$showDisabledDevices && hideDisabledPref) {
			for (const d of (data.authorizedDevices ?? []).filter((d) => d.disabled))
				selectedDevices.toggle({ serverId: d.serverId, deviceId: d.id }, false);
		}
	}

	// Define SAFE fallback defaults (Restore this section)

	// Prefer the shared store (populated by statistics or a previous map visit) when
	// the URL carries no explicit position params — avoids snapping back to defaults.
	// Reject stored 0,0 — that means the store was never set to a real position.
	const storedView = browser ? get(viewStateStore) : null;
	const hasStoredView =
		storedView != null &&
		storedView.zoom > 1 &&
		(storedView.longitude !== 0 || storedView.latitude !== 0);
	const defaultView = hasStoredView
		? {
				longitude: storedView.longitude,
				latitude: storedView.latitude,
				zoom: storedView.zoom,
				pitch: storedView.pitch ?? 0,
				bearing: storedView.bearing ?? 0
			}
		: {
				longitude: data.mapDefaults.longitude,
				latitude: data.mapDefaults.latitude,
				zoom: data.mapDefaults.zoom,
				pitch: 0,
				bearing: 0
			};
	let initialViewState = browser ? getInitialViewState(defaultView) : defaultView;
	$viewStateStore = initialViewState;

	let map: maplibregl.Map | null = null;
	let viewport: ViewportManager | null = null;

	// Every layer /map draws is a MapWorkspace group; it declares none of its own.

	// ── A drive opened from a link (TripLinks) ────────────────────────────────
	// The trip around the window's midpoint, as route analysis resolves it, framed
	// once loaded: the drive was asked for, so its frame becomes the camera. The
	// trip and its card are drawn only while a drive opened this way is up;
	// closing the card drops it and its window from the URL (the device stays).
	const tripUrl = urlSlice('trip');
	const link = linkedTrip(get(page).url, data.authorizedDevices ?? []);
	let driveOpen = false;
	$: if (driveOpen && !$pointRouteStats && !$pointRouteLoading && !$pointRouteError) {
		driveOpen = false;
		tripUrl.write({ from: null, to: null });
	}

	onMount(() => {
		const w = link?.window;
		if (!link || !w) return;
		// A follow would take the camera straight back from the frame.
		followDevice.set(null);
		selectedDevices.toggle(link.device, true);
		clearPointRoute();
		driveOpen = true;
		void selectPointRoute(link.device.deviceId, link.device.serverId, Math.round(w.at / 1000));
	});

	// Framed once per drive, when both the trip and the camera are there, in
	// whichever order they arrive.
	let framed: PointRouteStats | null = null;
	$: if (driveOpen && viewport && map && $pointRouteStats && $pointRouteStats !== framed) {
		framed = $pointRouteStats;
		void frameDrive(viewport, map, $pointRoutePath);
	}

	async function frameDrive(
		vm: ViewportManager,
		m: maplibregl.Map,
		path: TrackPoint[]
	): Promise<void> {
		if (path.length < 2) return;
		// The chart band below is reserved in this same update; once it is in the
		// DOM the map is resized to the space above it, so the fit is computed for
		// that space. MapShell keeps the picture still across an inset change only
		// while the camera is idle, so a band arriving mid-flight would cover part
		// of the trip.
		await tick();
		if (m.getContainer().clientHeight !== m.getCanvas().clientHeight) m.resize();
		const lngs = path.map((p) => p.lng);
		const lats = path.map((p) => p.lat);
		vm.fitBounds([
			[Math.min(...lngs), Math.min(...lats)],
			[Math.max(...lngs), Math.max(...lats)]
		]);
	}

	// ── The drive's chart, in the band under the map ──────────────────────────
	/** /api/drives/series answers windows up to its MAX_SPAN_H, 24 h. */
	const CHART_MAX_MS = 24 * 3_600_000;
	$: chartTrip =
		driveOpen && $pointRouteStats && $pointRouteStats.to - $pointRouteStats.from <= CHART_MAX_MS
			? $pointRouteStats
			: null;
	let series: Awaited<ReturnType<typeof driveSeries>> = null;
	let seriesFailed = false;
	let seriesAbort: AbortController | null = null;
	/** The chart's last picked instant: the marker's time while the pointer is elsewhere. */
	let chartCursor: number | null = null;
	$: loadSeries(chartTrip);

	function loadSeries(trip: PointRouteStats | null): void {
		seriesAbort?.abort();
		series = null;
		seriesFailed = false;
		chartCursor = null;
		if (!trip) return;
		const ctl = new AbortController();
		seriesAbort = ctl;
		driveSeries(trip, ctl.signal).then(
			(s) => {
				if (ctl.signal.aborted) return;
				series = s;
				seriesFailed = s === null;
			},
			() => {
				if (!ctl.signal.aborted) seriesFailed = true;
			}
		);
	}

	// The marker: the trip's own point nearest the chart's instant; none when the
	// trip has no point within the chart's gap of it.
	$: tripTimes = $pointRoutePath.map((p) => p.ts);
	$: markerAt = chartTrip && chartCursor !== null ? nearestIndex(tripTimes, chartCursor) : -1;
	$: chartMarker =
		markerAt < 0
			? []
			: [
					markerLayer(
						'drive-chart-cursor',
						[$pointRoutePath[markerAt].lng, $pointRoutePath[markerAt].lat],
						'cursor'
					)
				];

	// The band under the map. A set height on the map's container wins over the
	// bottom inset MapShell leaves for the band (top, height and bottom on one
	// absolute box: bottom is dropped), so the phone's height below yields to it.
	$: bandUp = !!chartTrip && !seriesFailed;
	let mapContainer: HTMLDivElement | null = null;
	function fitContainer(band: boolean): void {
		if (!mapContainer) return;
		const vh = window.visualViewport?.height ?? window.innerHeight;
		mapContainer.style.height =
			!band && window.matchMedia('(max-width: 767px)').matches ? `${vh}px` : '';
	}
	$: fitContainer(bandUp);

	function setupMap(m: maplibregl.Map, container: HTMLDivElement): () => void {
		map = m;
		mapContainer = container;

		const adjustForMobile = () => fitContainer(bandUp);
		const onViewportChange = () => {
			if (!map) return;
			adjustForMobile();
			setTimeout(() => map?.resize(), 150);
		};
		let resizeTimeout: ReturnType<typeof setTimeout> | null = null;
		const onDelayedResize = () => {
			if (resizeTimeout) clearTimeout(resizeTimeout);
			resizeTimeout = setTimeout(() => {
				if (map) map.resize();
			}, 300);
		};

		m.on('load', () => {
			setTimeout(() => m.resize(), 100);
			if (browser) {
				adjustForMobile();
				window.addEventListener('resize', onViewportChange);
				window.addEventListener('orientationchange', onViewportChange);
				window.addEventListener('scroll', onDelayedResize);
				if (window.visualViewport) {
					window.visualViewport.addEventListener('resize', onViewportChange);
					window.visualViewport.addEventListener('scroll', onViewportChange);
				}
			}
		});

		return () => {
			if (resizeTimeout) clearTimeout(resizeTimeout);
			destroyPointRoute();
			map = null;
			window.removeEventListener('resize', onViewportChange);
			window.removeEventListener('orientationchange', onViewportChange);
			window.removeEventListener('scroll', onDelayedResize);
			if (window.visualViewport) {
				window.visualViewport.removeEventListener('resize', onViewportChange);
				window.visualViewport.removeEventListener('scroll', onViewportChange);
			}
		};
	}

	beforeNavigate(() => {
		followDevice.set(null);
		flushViewStateToUrl(get(viewStateStore));
	});

	// --- Date State --- (Keep t_start, t_end here for binding)
	let t_end: Date = new Date();
	let t_start: Date = subYears(t_end, 1); // Default to last 1 year
</script>

<svelte:head>
	<title>KalaMaps - Map</title>
</svelte:head>

<MapWorkspace
	devices={visibleDevices}
	serverNames={data.serverNames ?? {}}
	prefs={data.user?.prefs ?? USER_PREFS_DEFAULTS}
	{disabledCount}
	bind:t_start
	bind:t_end
	{initialViewState}
	layers={{ pointRoute: driveOpen }}
	layerConfigs={chartMarker}
	dock={bandUp ? chartDock : undefined}
	bind:viewport
	onmapready={setupMap}
>
	{#snippet overlayExtras(m)}
		{#if !m && (!data.authorizedDevices || data.authorizedDevices.length === 0)}
			<p class="no-devices-message">No authorized devices found for this user.</p>
		{/if}
		<VehicleGauges />
		{#if $fupostaVisible}
			<FuturePositionStats on:hide={() => fupostaVisible.set(false)} />
		{/if}
		<RouteEtaOverlay />
	{/snippet}
</MapWorkspace>

{#snippet chartDock()}
	<div class="drive-chart km-scroll">
		{#if series}
			<DriveChart {series} cursor={chartCursor} onpick={(ms) => (chartCursor = ms)} />
		{:else}
			<p class="chart-wait">Loading the drive's chart…</p>
		{/if}
	</div>
{/snippet}

<style>
	/* The band's own height and resize are MapWorkspace's; the chart scrolls in it. */
	.drive-chart {
		flex: 1 1 auto;
		min-height: 0;
		overflow-y: auto;
	}
	.chart-wait {
		margin: 0;
		color: #777;
		font-size: 12px;
	}

	/* Add global reset for body margin/padding */
	:global(body) {
		margin: 0;
		padding: 0;
		height: 100%;
		overflow: hidden;
		position: fixed;
		width: 100%;
	}

	:global(html) {
		height: 100%;
		overflow: hidden;
	}

	/* Add style for no-devices message */
	.no-devices-message {
		position: absolute;
		top: 50%;
		left: 50%;
		transform: translate(-50%, -50%);
		background: rgba(255, 255, 255, 0.8);
		padding: 20px;
		border-radius: 5px;
		z-index: 10;
		font-size: 1.2em;
		color: #333;
	}

	:global(.maplibregl-canvas) {
		outline: none;
		position: relative; /* Ensure proper stacking context */
		z-index: 1; /* Keep map canvas below UI elements */
	}

	/* Optional: Style for Deck.gl tooltip if using picking */
	:global(.deck-tooltip) {
		font-family: Arial, sans-serif;
		font-size: 12px;
		background: rgba(0, 0, 0, 0.8);
		color: white;
		padding: 5px 8px;
		border-radius: 4px;
		pointer-events: none; /* Important */
	}

	/* Control placement lives in MapShell (left offset past the sidebar on
	   desktop, 56px chrome offsets on mobile) — this page only declares its
	   wider sidebar. The old page-local rules also moved the scale to the
	   RIGHT on mobile, colliding with the attribution. */
	:root {
		--sidebar-width: 450px; /* keep in sync with sidebar width */
	}
</style>
