<!-- Main Map Interface component -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { beforeNavigate } from '$app/navigation';
	import { page } from '$app/stores';

	import { get } from 'svelte/store';
	import maplibregl from 'maplibre-gl';
	import { viewStateStore } from '$lib/stores/viewState';
	import { getInitialViewState, flushViewStateToUrl } from '$lib/utils/viewStateUrl';
	import { linkedTrip, urlSlice } from '$lib/utils/urlState';
	import type { ViewportManager } from '$lib/utils/viewport/ViewportManager';
	import { browser } from '$app/environment';
	import MapWorkspace, { type MapTool } from '$lib/components/map/MapWorkspace.svelte';
	import FogTuner from '$lib/components/stats/FogTuner.svelte';
	import HeatControls from '$lib/components/stats/HeatControls.svelte';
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
		createDriveFramer
	} from '$lib/stores/pointRoute';
	import RouteEtaOverlay from '$lib/components/map/RouteEtaOverlay.svelte';

	import { subYears } from 'date-fns';
	import { DENSITY_FACTOR, trackPointsUrl } from '$lib/utils/trackPoints';
	import {
		FOG_DEFAULTS,
		mountFog,
		veilBackdrop,
		type Fog,
		type FogSettings
	} from '$lib/utils/fogLayer';
	import {
		loadHeatTuning,
		mountHeat,
		saveHeatTuning,
		type Heat,
		type HeatStatus,
		type HeatTier,
		type HeatTuning
	} from '$lib/utils/heatLayer';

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
		tiers: HeatTier[];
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

	const frameDrive = createDriveFramer();
	$: if (driveOpen) frameDrive(viewport, $pointRouteStats, $pointRoutePath);

	function setupMap(m: maplibregl.Map, container: HTMLDivElement): () => void {
		map = m;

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

	// ── Fog of war: an overlay (MapTool) over the map's devices and range ─────
	const FOG_TUNING_KEY = 'km_fog_tuning';
	function loadTuning(): FogSettings {
		try {
			const saved = JSON.parse(localStorage.getItem(FOG_TUNING_KEY) ?? 'null');
			return saved ? { ...FOG_DEFAULTS, ...saved } : FOG_DEFAULTS;
		} catch {
			return FOG_DEFAULTS;
		}
	}
	let fogSettings: FogSettings = browser ? loadTuning() : FOG_DEFAULTS;
	$: if (browser) localStorage.setItem(FOG_TUNING_KEY, JSON.stringify(fogSettings));
	let fog: Fog | null = null;
	$: fog?.set(
		trackPointsUrl(
			`${location.protocol}//${location.host}`,
			$selectedDevices,
			t_start,
			t_end,
			DENSITY_FACTOR
		)
	);
	$: fog?.paint(fogSettings);

	// ── Heatmap: an overlay (MapTool) over the map's devices and range ────────
	let heatSettings: HeatTuning = loadHeatTuning();
	$: saveHeatTuning(heatSettings);
	let heat: Heat | null = null;
	let heatStatus: HeatStatus | null = null;
	$: heat?.set($selectedDevices, t_start, t_end);
	$: heat?.tune(heatSettings);
	let tools: MapTool[];
	$: tools = [
		{
			name: 'fog',
			label: 'Fog of war',
			icon: 'cloud',
			buildings3d: false,
			mapBackground: veilBackdrop(fogSettings),
			controls: fogControls,
			onmapready: (m) => {
				const f = mountFog(m, fogSettings);
				fog = f;
				return () => {
					f.destroy();
					fog = null;
				};
			}
		},
		{
			name: 'heat',
			label: 'Heatmap',
			icon: 'local_fire_department',
			buildings3d: false,
			// The dim's colour under the canvas until the style draws (the white flash).
			mapBackground: veilBackdrop({ ...FOG_DEFAULTS, veil: heatSettings.dim }),
			controls: heatControls,
			onmapready: (m) => {
				const h = mountHeat(m, data.tiers, heatSettings, (st) => (heatStatus = st));
				heat = h;
				return () => {
					h.destroy();
					heat = null;
					heatStatus = null;
				};
			}
		}
	];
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
	{tools}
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

{#snippet fogControls()}
	<FogTuner bind:settings={fogSettings} />
{/snippet}

{#snippet heatControls()}
	<HeatControls bind:settings={heatSettings} status={heatStatus} />
{/snippet}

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
