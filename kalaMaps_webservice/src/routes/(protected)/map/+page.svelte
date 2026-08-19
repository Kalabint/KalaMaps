<!-- Main Map Interface component -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { beforeNavigate } from '$app/navigation';

	import { get } from 'svelte/store';
	import maplibregl from 'maplibre-gl';
	import { viewStateStore } from '$lib/stores/viewState';
	import { getInitialViewState, flushViewStateToUrl } from '$lib/utils/viewStateUrl';
	import { browser } from '$app/environment';
	import { turboColor } from '$lib/utils/colormap';
	import { KNOTS_TO_KMH } from '$lib/shared/units';
	import DeckGLOverlay from '$lib/components/map/DeckGLOverlay.svelte';
	import Sidebar from '$lib/components/Sidebar.svelte';
	import VehicleGauges from '$lib/components/map/VehicleGauges.svelte';
	import FuturePositionStats from '$lib/components/map/FuturePositionStats.svelte';
	import { fupostaVisible } from '$lib/stores/ui';
	import { handleMapClick } from '$lib/utils/osrm_router.js';
	import { pointRouteMode } from '$lib/stores/ui';
	import { pointRoutePath, selectPointRoute, destroyPointRoute } from '$lib/stores/pointRoute';
	import { buildTrackSegments, type TrackSegment } from '$lib/utils/follow/pathClick';
	import PointRoutePanel from '$lib/components/map/PointRoutePanel.svelte';
	import { updateFuturePath, clearFuturePath } from '$lib/utils/future_path.js';
	import RouteInfoPanel from '$lib/components/map/RouteInfoPanel.svelte';
	import RouteEndpointMarkers from '$lib/components/map/RouteEndpointMarkers.svelte';
	import RouteEtaOverlay from '$lib/components/map/RouteEtaOverlay.svelte';
	import { routeLayerData, futurePathData } from '$lib/stores/shared';

	import { formatISO, isValid, subYears } from 'date-fns';

	import { DataFilterExtension } from '@deck.gl/extensions';

	import { ViewportManager } from '$lib/utils/viewport/ViewportManager';
	import '$lib/utils/live/deviceFollower'; // wake-lock on follow (side-effect)
	import { openTRCWebSocket } from '$lib/utils/live/traccar_ws';
	import MapShell from '$lib/components/map/MapShell.svelte';

	// *** Live Data Imports ***
	import {
		LiveData,
		scatterplot_data,
		iconLayer_data,
		deviceData,
		followDevice,
		type TraccarPosition,
		type TraccarDevice,
		type ScatterEntry,
		type IconEntry
	} from '$lib/stores/shared';
	import type { SessionUser } from '$lib/types';

	import { selectedDevices, selectedDeviceKeys } from '$lib/stores/devices';
	import { loadDeviceDetails } from '$lib/stores/deviceInfo';
	import { USER_PREFS_DEFAULTS } from '$lib/userPrefs';
	import { deviceRefKey, encodeDeviceRefs } from '$lib/deviceRef';
	import { processData, seedTrail } from '$lib/utils/live/dataProcessing';

	// Define structure matching the layout load return
	interface FrontendDevice {
		serverId: string;
		id: number;
		name: string;
		disabled: boolean;
	}

	// Minimal shape of an MVT vector-tile feature as seen by deck.gl accessors.
	interface MvtFeature {
		properties?: { server_id?: string; deviceid?: number; speed?: number };
	}

	interface PageData {
		user: SessionUser;
		authorizedDevices?: FrontendDevice[]; // Updated property name and type
		serverNames?: Record<string, string>;
		mapDefaults: { latitude: number; longitude: number; zoom: number };
	}

	export let data: PageData;

	// MVT feature speed is KNOTS (D-CONV). Same ramp as always: 4-knot buckets,
	// knots -> km/h (x1.85), normalized over 0..200 km/h — now via the shared
	// Turbo LUT instead of a string round-trip through the old polynomial impl.
	function getColorForSpeed(speed: number | undefined | null): [number, number, number, number] {
		if (speed === undefined || speed === null) return [0, 124, 191, 204];
		const bucket = Math.min(Math.max(0, Math.floor(speed / 4)), 50);
		return turboColor((bucket * 4 * 1.85) / 200, 204);
	}

	/**
	 * Turbo for a speed already in km/h, over the SAME 0..200 range
	 * getColorForSpeed normalises its knots to. Both scales have to agree: the
	 * trip line is drawn directly over the speed-coloured point cloud, and a hue
	 * that means 90 km/h in the line and 140 in the points underneath it is worse
	 * than no colour at all. Fixed range, not the trip's own max, for the same
	 * reason — a per-trip max would recolour the line against a cloud that never
	 * moves.
	 */
	function speedColorKmh(kmh: number, alpha = 255): [number, number, number, number] {
		return turboColor(kmh / 200, alpha);
	}

	// Speed color for future path segments
	function _speedColor(speed_kmh: number): [number, number, number, number] {
		return getColorForSpeed(speed_kmh);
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
	let viewportManager: ViewportManager | null = null;

	let mvtDensityFactor = 1.0; // State for MVT density factor - Default to 1.0
	let densityRampedUp = false; // Flag to ensure ramp-up happens only once

	// Density ramp: the first viewport paints at 1.0 (the tier's own spacing, so
	// the fewest features), then detail is added once those tiles are in.
	//
	// 0.1, NOT a larger value: the factor multiplies the TIER's distance, and a
	// tier serves a BAND of zooms (tier 5 = 32 m covers z14-z17). Inside a band
	// the tier's spacing doubles per zoom step, so at factor 1.0 it is 2.5 px at
	// the band's min_zoom but 39 px at the top. The 0.1 is what compensates for
	// that: measured at lat 47, it gives 0.25 px at z6-z12 and 0.98-3.9 px at
	// z15-z19. Raising it to 0.3 was tried and REVERTED -- 5.9 px at z16, 11.8 px
	// at z17, visibly sparse tracks.
	//
	// The real fix is a tolerance derived from the zoom rather than from the tier
	// (target_px * tile_span_3857 / 512), which would hold one pixel everywhere
	// instead of sweeping 0.25 -> 3.9 px across the ladder.
	function rampUpDensity() {
		if (!densityRampedUp && mvtDensityFactor !== 0.1) {
			mvtDensityFactor = 0.1;
			densityRampedUp = true;
		}
	}

	// --- Reactive MVT URL Construction (Use STORE) ---
	let currentMvtUrl = ''; // Define here
	$: {
		if (baseUrl && $selectedDevices.length > 0 && isValid(t_start) && isValid(t_end)) {
			const startISO = formatISO(t_start);
			const endISO = formatISO(t_end);
			const urlTemplate = `${baseUrl}/api/v1/mvt/{z}/{x}/{y}.mvt`;
			currentMvtUrl = `${urlTemplate}?device_ids=${encodeDeviceRefs($selectedDevices)}&t_start=${encodeURIComponent(startISO)}&t_end=${encodeURIComponent(endISO)}&density_factor=${mvtDensityFactor}`;
		} else {
			currentMvtUrl = '';
		}
	}

	// True when an MVT feature's (server_id, deviceid) is in the current selection.
	function mvtFeatureSelected(feature: MvtFeature): boolean {
		const p = feature?.properties;
		if (!p || p.deviceid === undefined || p.server_id === undefined) return false;
		return $selectedDeviceKeys.has(deviceRefKey({ serverId: p.server_id, deviceId: p.deviceid }));
	}

	// *** Reactive Layer Configurations (Use STORE) ***
	// Widened element type: the three literal configs infer a narrow union that
	// rejects the concat()ed route/future-path shapes (DeckGLOverlay takes any[]).
	$: deckLayerConfigs = (
		[
			// --- MVT Layer (Historical Tracks) ---
			{
				id: 'device-tracks-mvt',
				type: 'MVTLayer',
				visible: !!currentMvtUrl,
				props: {
					data: currentMvtUrl,
					binary: true,
					pointType: 'circle',
					filled: true,
					getFillColor: (feature: MvtFeature) =>
						mvtFeatureSelected(feature)
							? getColorForSpeed(feature?.properties?.speed)
							: [0, 0, 0, 0],
					getLineColor: (feature: MvtFeature) =>
						mvtFeatureSelected(feature)
							? getColorForSpeed(feature?.properties?.speed)
							: [0, 0, 0, 0],
					getLineWidth: (feature: MvtFeature) => (mvtFeatureSelected(feature) ? 3 : 0),
					lineWidthMinPixels: 1,
					getFilterValue: (d: MvtFeature) => (mvtFeatureSelected(d) ? 1 : 0),
					filterRange: [1, 1],
					onViewportLoad: rampUpDensity,
					pointRadiusMinPixels: 2
				},
				extensions: [new DataFilterExtension({ filterSize: 1 })],
				updateTriggers: {
					getFillColor: [$selectedDeviceKeys, getColorForSpeed],
					getLineColor: [$selectedDeviceKeys, getColorForSpeed],
					getLineWidth: [$selectedDeviceKeys],
					getFilterValue: [$selectedDeviceKeys],
					data: [currentMvtUrl]
				},
				pickable: true
			},
			// --- Scatterplot Layer (Live Track) ---
			{
				id: 'live-track-scatterplot-layer',
				type: 'ScatterplotLayer',
				visible: true, // Always visible for now
				pickable: false,
				props: {
					data: $scatterplot_data, // Use reactive store data
					getPosition: (d: ScatterEntry) => d.position,
					getRadius: (d: ScatterEntry) => d.size ?? 1,
					getFillColor: (d: ScatterEntry) => d.color ?? [255, 0, 0, 255],
					radiusMinPixels: 2
					// radiusMaxPixels: 3, // Remove max radius constraint to match old behavior
				}
			},
			// --- Icon Layer (Live Devices) ---
			{
				id: 'live-devices-icon-layer',
				type: 'IconLayer',
				visible: true, // Always visible for now
				pickable: true,
				props: {
					data: $iconLayer_data, // Use reactive store data
					iconAtlas:
						'https://raw.githubusercontent.com/visgl/deck.gl-data/master/website/icon-atlas.png',
					iconMapping: {
						marker: { x: 0, y: 0, width: 128, height: 128, mask: true, anchorY: 128 }
					},
					getPosition: (d: IconEntry) => d.coordinates,
					getIcon: (d: IconEntry) => d.icon ?? 'marker',
					getSize: (d: IconEntry) => d.size ?? 20, // Still uses data.size or defaults
					getColor: (d: IconEntry) => d.color ?? [0, 128, 0, 255],
					sizeUnits: 'meters',
					sizeScale: 15,
					sizeMinPixels: 30,
					sizeMaxPixels: 75
					// billboard: true, // Remove billboard when using sizeUnits: 'meters'
				}
			}
		] as Record<string, unknown>[]
	)
		.filter((config) => config !== null)
		.concat($routeLayerData.map((layerConfig) => ({ ...layerConfig, type: 'PathLayer' })))
		.concat(
			$futurePathData.map((seg, i) => ({
				id: `future-path-${i}`,
				type: 'PathLayer',
				data: [{ path: seg.path }],
				getPath: (d: { path: number[][] }) => d.path,
				getColor: _speedColor(seg.speed_kmh),
				widthMinPixels: 3,
				widthMaxPixels: 6,
				widthScale: 3,
				opacity: 0.6,
				capRounded: true,
				jointRounded: true,
				depthTest: false
			}))
		)
		.concat(
			$pointRoutePath.length > 1
				? (() => {
						const shared = {
							type: 'PathLayer',
							pickable: false,
							capRounded: true,
							jointRounded: true,
							depthTest: false,
							// PIXELS, not PathLayer's default of metres. A metre-width line keeps
							// widening once the zoom makes 1 m exceed widthMinPixels, so both the
							// casing and its margin grew on zoom-in. An outline marks the line; it
							// is not a ground feature, so it holds its screen width at every zoom.
							widthUnits: 'pixels'
						};
						// Casing first, then core: the point cloud stays visible underneath, so
						// the trip needs its own outline to read against speed-coloured points —
						// and now that the core is speed-coloured too, the black outline is what
						// still separates the two.
						//
						// Casing is ONE polyline, core is per-segment: only the core needs a
						// colour per fix, and one wide black path tessellates once instead of
						// once per segment.
						return [
							{
								...shared,
								id: 'point-route-casing',
								data: [{ path: $pointRoutePath.map((pt) => [pt.lng, pt.lat]) }],
								getPath: (d: { path: number[][] }) => d.path,
								getColor: [0, 0, 0, 235],
								// 8, not 11: the outline the eye sees is the MARGIN either side of
								// the 5 px core, so halving it means 3 px -> 1.5 px per side. Halving
								// the width value itself (11 -> 5.5) leaves 0.25 px and no outline.
								getWidth: 8
							},
							{
								...shared,
								id: 'point-route-core',
								// Shared {idx, path, speed} builder — same segments trip-replay
								// colours, no chord gate here: the trip is loaded at full detail,
								// so there are no coarse-LOD chords to suppress.
								data: buildTrackSegments($pointRoutePath),
								getPath: (d: TrackSegment) => d.path,
								getColor: (d: TrackSegment) => speedColorKmh(d.speed),
								getWidth: 5
							}
						];
					})()
				: []
		);

	/**
	 * Point-route mode: a click on a rendered track point resolves the ONE trip
	 * that point belongs to. Only fires on a feature hit (DeckGLOverlay dispatches
	 * featureClick with info.object), so empty-map clicks still reach the router.
	 */
	function onFeatureClick(e: CustomEvent) {
		if (!$pointRouteMode) return;
		const feature = e.detail?.feature;
		// The tile carries every AUTHORIZED device (the MVT route builds its pair
		// set from allowedDevices, not the picker), and deck.gl picks features the
		// DataFilterExtension has filtered out — a deselected device is invisible
		// but still hittable. Honour the picker here or a click lands on a device
		// the user switched off.
		if (!mvtFeatureSelected(feature)) return;
		const props = feature?.properties;
		const deviceId = Number(props?.deviceid);
		const ts = Number(props?.timestamp);
		if (!Number.isFinite(deviceId) || !Number.isFinite(ts)) return;
		void selectPointRoute(deviceId, String(props?.server_id ?? ''), ts);
	}

	// *** Reactive Statement to Trigger Data Processing ***
	$: if (browser && $LiveData) {
		processData();
		// Update future path for the followed device
		const _followedId = $followDevice;
		if (_followedId !== null) {
			const _pos = $LiveData.positions?.[_followedId];
			if (_pos?.longitude != null && _pos?.latitude != null) {
				updateFuturePath({
					longitude: _pos.longitude,
					latitude: _pos.latitude,
					course: _pos.course,
					speed: _pos.speed
				});
			}
		}
	}

	// ─────────────────────────────────────────────────────────────────────────
	// Live follow camera: the ViewportManager owns the whole follow path
	// (buffering, per-frame loop, heading spring, gesture yield/resume) — this
	// page only feeds it fixes. The followDevice store drives the session via
	// the VM's own subscription; the two-tier disengage (gesture yield + 2 s
	// auto-resume, double-click = permanent) lives in the VM too.
	// ─────────────────────────────────────────────────────────────────────────

	// Traccar reports speed in knots — convert to km/h (the VM buffer uses km/h).
	function pushFix(p: TraccarPosition | undefined): void {
		// typeof NaN === 'number' — must check isFinite explicitly, or a bad fix
		// would interpolate to a NaN center and crash MapLibre ("failed to invert matrix").
		if (!p || !Number.isFinite(p.latitude) || !Number.isFinite(p.longitude)) return;
		viewportManager?.pushFix({
			ts: Date.now(),
			lat: p.latitude,
			lng: p.longitude,
			course: typeof p.course === 'number' && Number.isFinite(p.course) ? p.course : undefined,
			speed: typeof p.speed === 'number' && Number.isFinite(p.speed) ? p.speed * KNOTS_TO_KMH : 0
		});
	}

	// Page-side follow bookkeeping: only the future-path overlay is ours.
	followDevice.subscribe(() => clearFuturePath());

	// Feed each new fix for the followed device into the VM's buffer (also fires
	// on device switch, seeding the new session from the last known position).
	$: if (browser && $LiveData && $followDevice !== null) {
		pushFix($LiveData.positions?.[$followDevice]);
	}

	// ViewportManager handles all map synchronization
	// No more complex reactive statements needed!

	// *** Define baseUrl at top level, guarded by browser check ***
	let baseUrl = '';
	if (browser) {
		const protocol = window.location.protocol;
		const host = window.location.host;
		baseUrl = `${protocol}//${host}`;
	}

	// onMount: Initialize stores and map
	onMount(() => {
		// Live relay socket — map-only; the other pages don't consume the feed.
		openTRCWebSocket();
		// Sidebar row detail (status/battery/fields): load-time snapshot, then the
		// WS patches it. Best-effort — a failure just leaves name-only rows.
		loadDeviceDetails();

		const authorizedDevs = data.authorizedDevices ?? [];
		if (authorizedDevs.length > 0) {
			const initialDeviceStoreData: Record<number, TraccarDevice> = {};
			authorizedDevs.forEach((device) => {
				initialDeviceStoreData[device.id] = {
					id: device.id,
					name: device.name
				};
			});
			deviceData.set(initialDeviceStoreData);
			selectedDevices.setAll(authorizedDevs.map((d) => ({ serverId: d.serverId, deviceId: d.id })));
		} else {
			deviceData.set({});
			selectedDevices.clear();
		}

		// Live-trail bridge: seed the recent window the map is otherwise blind to
		// (newer than MVT, older than the first WS frame). Best-effort, trail only.
		fetch('/api/live-bridge')
			.then((res) => (res.ok ? res.json() : { positions: [] }))
			.then((bridge) => seedTrail(bridge.positions ?? []))
			.catch(() => {});
	});

	function setupMap(m: maplibregl.Map, container: HTMLDivElement): () => void {
		map = m;
		viewportManager = new ViewportManager(m, initialViewState);

		const adjustForMobile = () => {
			const vh = window.visualViewport?.height ?? window.innerHeight;
			container.style.height = window.matchMedia('(max-width: 767px)').matches ? `${vh}px` : '100%';
		};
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
			viewportManager?.destroy();
			viewportManager = null;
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

<MapShell {initialViewState} onmapready={setupMap}>
	{#snippet overlay(m)}
		{#if m}
			<DeckGLOverlay
				map={m}
				layerConfigs={deckLayerConfigs}
				on:click={(e) => handleMapClick(e.detail.info, e.detail.event)}
				on:featureClick={onFeatureClick}
			/>
			<RouteEndpointMarkers map={m} />
		{/if}
		{#if !map && (!data.authorizedDevices || data.authorizedDevices.length === 0)}
			<p class="no-devices-message">No authorized devices found for this user.</p>
		{/if}
		<VehicleGauges />
		{#if $fupostaVisible}
			<FuturePositionStats on:hide={() => fupostaVisible.set(false)} />
		{/if}
		<PointRoutePanel />
		<RouteInfoPanel />
		<RouteEtaOverlay />
	{/snippet}

	<Sidebar
		devices={data.authorizedDevices ?? []}
		serverNames={data.serverNames ?? {}}
		prefs={data.user?.prefs ?? USER_PREFS_DEFAULTS}
		bind:t_start
		bind:t_end
	/>
</MapShell>

<style>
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
