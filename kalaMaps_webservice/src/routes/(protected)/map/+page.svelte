<!-- Main Map Interface component -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { beforeNavigate } from '$app/navigation';

	import { get } from 'svelte/store';
	import maplibregl from 'maplibre-gl';
	import { viewStateStore } from '$lib/stores/viewState';
	import { getInitialViewState, flushViewStateToUrl } from '$lib/utils/viewStateUrl';
	import { browser } from '$app/environment';
	import getSpeedColor from '$lib/utils/colors';
	import DeckGLOverlay from '$lib/components/map/DeckGLOverlay.svelte';
	import Sidebar from '$lib/components/Sidebar.svelte';
	import VehicleGauges from '$lib/components/map/VehicleGauges.svelte';
	import FuturePositionStats from '$lib/components/map/FuturePositionStats.svelte';
	import { fupostaVisible } from '$lib/stores/ui';
	import { handleMapClick } from '$lib/utils/osrm_router.js';
	import { updateFuturePath, clearFuturePath } from '$lib/utils/future_path.js';
	import RouteInfoPanel from '$lib/components/map/RouteInfoPanel.svelte';
	import RouteEtaOverlay from '$lib/components/map/RouteEtaOverlay.svelte';
	import { routeLayerData, futurePathData } from '$lib/stores/shared';

	import { formatISO, isValid, subYears } from 'date-fns';

	import { DataFilterExtension } from '@deck.gl/extensions';

	import { ViewportManager } from '$lib/utils/viewport/ViewportManager';
	import { setViewportManager } from '$lib/utils/live/deviceFollower';
	import { FollowEngine } from '$lib/utils/follow/followEngine';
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

	interface MapDefaults {
		latitude: number | null;
		longitude: number | null;
		zoom: number | null;
	}

	interface PageData {
		user: SessionUser;
		authorizedDevices?: FrontendDevice[]; // Updated property name and type
		serverNames?: Record<string, string>;
		mapDefaults?: MapDefaults;
	}

	export let data: PageData;

	// Pre-compute colors for different speed ranges (Restore this section)
	const speedColors = Array.from({ length: 51 }, (_, i) => {
		const speed = i * 4; // 0, 4, 8, ..., 200
		return getSpeedColor(speed * 1.85, 0, 200);
	});

	// Helper to parse hex/rgb (Restore this section)
	function parseColorString(colorStr: string): [number, number, number] | null {
		let match = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(colorStr);
		if (match) return [parseInt(match[1], 16), parseInt(match[2], 16), parseInt(match[3], 16)];
		match = /^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/i.exec(colorStr);
		if (match) {
			const r = parseInt(match[1], 10),
				g = parseInt(match[2], 10),
				b = parseInt(match[3], 10);
			if (!isNaN(r) && !isNaN(g) && !isNaN(b)) return [r, g, b];
		}
		return null;
	}

	// Color lookup function (Restore this section)
	function getColorForSpeed(speed: number | undefined | null): [number, number, number, number] {
		const defaultColorRgb: [number, number, number, number] = [0, 124, 191, 204];
		if (speed === undefined || speed === null) return defaultColorRgb;
		const index = Math.min(Math.max(0, Math.floor(speed / 4)), 50);
		const colorString = speedColors[index];
		if (typeof colorString !== 'string') {
			console.warn('getSpeedColor did not return a string, using default.');
			return defaultColorRgb;
		}
		const rgb = parseColorString(colorString);
		if (!rgb) {
			console.warn(`Failed to parse color string: ${colorString}, using default.`);
			return defaultColorRgb;
		}
		return [rgb[0], rgb[1], rgb[2], 204];
	}

	// Speed color for future path segments
	function _speedColor(speed_kmh: number): [number, number, number, number] {
		return getColorForSpeed(speed_kmh);
	}

	// Define SAFE fallback defaults (Restore this section)
	const SAFE_DEFAULT_LONGITUDE = 8.539618213015817;
	const SAFE_DEFAULT_LATITUDE = 47.37807458178747;
	const SAFE_DEFAULT_ZOOM = 6;

	// Prefer the shared store (populated by h3-stats or a previous map visit) when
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
				longitude: data.mapDefaults?.longitude || SAFE_DEFAULT_LONGITUDE,
				latitude: data.mapDefaults?.latitude || SAFE_DEFAULT_LATITUDE,
				zoom: data.mapDefaults?.zoom || SAFE_DEFAULT_ZOOM,
				pitch: 0,
				bearing: 0
			};
	let initialViewState = browser ? getInitialViewState(defaultView) : defaultView;
	$viewStateStore = initialViewState;

	let map: maplibregl.Map | null = null;
	let deckOverlayComponent: DeckGLOverlay;
	let viewportManager: ViewportManager | null = null;

	let mvtDensityFactor = 1.0; // State for MVT density factor - Default to 1.0
	let densityRampedUp = false; // Flag to ensure ramp-up happens only once

	// Function to handle the density ramp-up
	function rampUpDensity() {
		if (!densityRampedUp && mvtDensityFactor !== 0.1) {
			mvtDensityFactor = 0.1;
			densityRampedUp = true;
			console.log('Initial viewport loaded, ramping up MVT density to:', mvtDensityFactor);
		}
	}

	// --- Reactive MVT URL Construction (Use STORE) ---
	let currentMvtUrl = ''; // Define here
	$: {
		console.log('[%s] Recalculating MVT URL because dependencies changed...', '+page.svelte', {
			visibleIDsCount: $selectedDevices.length,
			baseUrl,
			t_start_valid: isValid(t_start),
			t_end_valid: isValid(t_end)
		});
		if (baseUrl && $selectedDevices.length > 0 && isValid(t_start) && isValid(t_end)) {
			const startISO = formatISO(t_start);
			const endISO = formatISO(t_end);
			const urlTemplate = `${baseUrl}/api/v1/mvt/{z}/{x}/{y}.mvt`;
			currentMvtUrl = `${urlTemplate}?device_ids=${encodeDeviceRefs($selectedDevices)}&t_start=${encodeURIComponent(startISO)}&t_end=${encodeURIComponent(endISO)}&density_factor=${mvtDensityFactor}`;
			console.log('[MVT URL Calc] Updated URL (Using Store):%s', currentMvtUrl);
		} else {
			if (currentMvtUrl !== '') {
				console.log('[MVT URL Calc] Clearing URL due to missing dependencies.');
			}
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
		);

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
					course: _pos.course
				});
			}
		}
	}

	// ─────────────────────────────────────────────────────────────────────────
	// Live follow camera — α-β filter (GPS smoothing) + spring-damper (camera).
	// The filter produces a continuous estimate of vehicle position+velocity from
	// the discrete WS stream; the spring pulls the camera toward that estimate
	// every RAF frame. Same code path for 0.2 Hz / 1 Hz / 10 Hz / burst — the
	// filter math absorbs all of it.
	// State must be declared above followDevice.subscribe — that callback fires
	// synchronously on init and would TDZ otherwise.
	// ─────────────────────────────────────────────────────────────────────────
	const followEngine = new FollowEngine();
	let followRaf: number | null = null;

	// Traccar reports speed in knots — convert to km/h (FollowEngine + VM use km/h).
	const KNOTS_TO_KMH = 1.852;
	function pushFix(p: TraccarPosition | undefined): void {
		// typeof NaN === 'number' — must check isFinite explicitly, or a bad fix
		// would interpolate to a NaN center and crash MapLibre ("failed to invert matrix").
		if (!p || !Number.isFinite(p.latitude) || !Number.isFinite(p.longitude)) return;
		if (p.latitude === 0 && p.longitude === 0) return; // Traccar default for "no fix"
		// Tell the VM a genuine new fix arrived so it can measure the live input rate.
		const last = followEngine.latest;
		if (!last || last.lat !== p.latitude || last.lng !== p.longitude) {
			viewportManager?.noteInputFix();
		}
		followEngine.push({
			ts: Date.now(),
			lat: p.latitude,
			lng: p.longitude,
			course: typeof p.course === 'number' && Number.isFinite(p.course) ? p.course : undefined,
			speed: typeof p.speed === 'number' && Number.isFinite(p.speed) ? p.speed * KNOTS_TO_KMH : 0
		});
	}

	// *** Subscribe to followDevice store ***
	let currentFollowedDeviceId: number | null = null;
	followDevice.subscribe((value: number | null) => {
		// Tear down any previous follow first so a direct switch A→B behaves like
		// A→null→B (mirror the unfollow path) — avoids a crash from stale follow state.
		clearFuturePath();
		stopFollowTick();
		followEngine.reset();
		currentFollowedDeviceId = value;
		if (browser && value !== null) {
			pushFix(get(LiveData)?.positions?.[value]);
			startFollowTick();
		}
	});

	function followTick() {
		followRaf = null;
		if (currentFollowedDeviceId === null || !viewportManager) return;
		// Sample the buffer at (now - adaptive lag): the camera trails the latest fix,
		// turning fixes of any rate into smooth, interpolated motion.
		const target = followEngine.sampleAt(Date.now() - followEngine.lagMs);
		if (target) viewportManager.follow(target);
		followRaf = requestAnimationFrame(followTick);
	}

	function startFollowTick() {
		if (followRaf !== null) return;
		followRaf = requestAnimationFrame(followTick);
	}
	function stopFollowTick() {
		if (followRaf !== null) {
			cancelAnimationFrame(followRaf);
			followRaf = null;
		}
	}

	// Feed each new fix for the followed device into the buffer.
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
		setViewportManager(viewportManager);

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

<MapShell {initialViewState} onmapready={setupMap}>
	{#snippet overlay(m)}
		{#if m}
			<DeckGLOverlay
				bind:this={deckOverlayComponent}
				map={m}
				layerConfigs={deckLayerConfigs}
				on:click={(e) => handleMapClick(e.detail.info, e.detail.event)}
			/>
		{/if}
		{#if !map && (!data.authorizedDevices || data.authorizedDevices.length === 0)}
			<p class="no-devices-message">No authorized devices found for this user.</p>
		{/if}
		<VehicleGauges />
		{#if $fupostaVisible}
			<FuturePositionStats on:hide={() => fupostaVisible.set(false)} />
		{/if}
		<RouteInfoPanel />
		<RouteEtaOverlay />
	{/snippet}

	<Sidebar
		devices={data.authorizedDevices ?? []}
		serverNames={data.serverNames ?? {}}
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

	:root {
		--sidebar-width: 450px; /* keep in sync with sidebar width */
	}

	/* Position MapLibre bottom-left control group to the right of sidebar on desktop */
	:global(.maplibregl-ctrl-bottom-left) {
		left: var(--sidebar-width);
		right: auto;
		bottom: 20px;
		transition: left 0.3s ease;
	}

	/* On mobile/tablet position controls on the right side */
	@media (max-width: 1023px) {
		:global(.maplibregl-ctrl-bottom-left) {
			left: auto;
			right: 10px;
			bottom: 10px;
		}

		/* Adjust top controls to avoid notches and status bars */
		:global(.maplibregl-ctrl-top-left),
		:global(.maplibregl-ctrl-top-right) {
			top: 60px; /* Move down from the top where browser controls often appear */
		}

		/* Move bottom-right controls up */
		:global(.maplibregl-ctrl-bottom-right) {
			bottom: 70px;
		}
	}

	/* Stack controls in mobile to avoid overlap */
	@media (max-width: 767px) {
		:global(.maplibregl-ctrl-group) {
			margin: 5px 0;
		}
	}
</style>
