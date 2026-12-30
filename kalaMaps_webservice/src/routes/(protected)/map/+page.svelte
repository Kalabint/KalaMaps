<!-- Main Map Interface component -->
<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { page } from '$app/stores';

	import { get } from 'svelte/store';
	import * as maplibregl from 'maplibre-gl';
	import { viewStateStore } from '$lib/stores/viewState';
	import { getInitialViewState } from '$lib/utils/viewStateUrl';
	import { linkedTrip, parsePeriod, trafficUrl, urlSlice } from '$lib/utils/urlState';
	import type { ViewportManager } from '$lib/utils/viewport/ViewportManager';
	import { browser } from '$app/environment';
	import MapWorkspace, { type MapTool } from '$lib/components/map/MapWorkspace.svelte';
	import { readSavedTuning, writeSavedTuning } from '$lib/utils/devTuning';
	import { frameDemoWith } from '$lib/components/DemoData.svelte';
	import { DEMO_BOUNDS } from '$lib/shared/demo';
	import DevicePanel, { listDevices } from '$lib/components/map/DevicePanel.svelte';
	import FogTuner from '$lib/components/insights/FogTuner.svelte';
	import HeatControls from '$lib/components/insights/HeatControls.svelte';
	import TrafficControls from '$lib/components/insights/TrafficControls.svelte';
	import TrafficOverlay from '$lib/components/insights/TrafficOverlay.svelte';
	import TravelTimeControls from '$lib/components/insights/TravelTimeControls.svelte';
	import PassesPanel from '$lib/components/passes/PassesPanel.svelte';
	import { PassesController } from '$lib/components/passes/passes.svelte';
	import { afterSpotClick, watchPassesEntry } from '$lib/components/passes/passesFold';
	import VehicleGauges from '$lib/components/map/VehicleGauges.svelte';
	import MapRouteStrip from '$lib/components/map/MapRouteStrip.svelte';
	import { fupostaVisible, passesMode, showDisabledDevices } from '$lib/stores/ui';
	import { statsAccess } from '$lib/stores/statsAccess';
	import { nameSpot, places } from '$lib/stores/places';
	import { mountPlaceLabels, type PlaceLabels } from '$lib/utils/placeLabels';
	import { onLongPress } from '$lib/utils/longPress';
	import { activeMapMode } from '$lib/stores/ui';
	import { setLayerLoading } from '$lib/stores/mapLoading';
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
	import { tileRevision } from '$lib/utils/trackTiles';
	import { FOG_DEFAULTS, mountFog, type Fog, type FogSettings } from '$lib/utils/fogLayer';
	import {
		loadHeatTuning,
		mountHeat,
		saveHeatTuning,
		type Heat,
		type HeatStatus,
		type HeatTier,
		type HeatTuning
	} from '$lib/utils/heatLayer';
	import {
		legendMax,
		legendMeasure,
		mountTraffic,
		type Traffic,
		type TrafficState
	} from '$lib/utils/trafficLayer';
	import { accelThresh, colorMode, trafficShow } from '$lib/stores/h3HeatmapStore';
	import { heatScale } from '$lib/utils/heatColor';
	import { TURBO_GRADIENT } from '$lib/utils/colormap';
	import {
		mountTravelTime,
		type TravelTime,
		type TravelTimeState
	} from '$lib/utils/travelTimeLayer';

	// *** Live Data Imports ***
	import { followDevice, LiveData } from '$lib/stores/shared';
	import { deviceRefKey } from '$lib/deviceRef';
	import { createUnknownDeviceWatch } from '$lib/utils/live/unknownDevices';
	import { askDeviceList } from '$lib/utils/live/deviceList';
	import type { SessionUser } from '$lib/types';
	import type { ZoomBracketRange } from '$lib/utils/follow/trackLod';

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
		h3Mode: 'heavy' | 'light';
		layerConfig: ZoomBracketRange[];
	}

	export let data: PageData;

	// The one device list every map surface consumes (sidebar, search, selection,
	// live layer seeding). Filtering HERE is what makes the pref total: a device
	// absent from this list exists nowhere on the page.
	$: prefs = data.user?.prefs ?? USER_PREFS_DEFAULTS;
	$: hideDisabledPref = prefs.hideDisabledDevices;
	$: ({ devices: visibleDevices, disabledCount } = listDevices(
		data.authorizedDevices ?? [],
		prefs,
		$showDisabledDevices
	));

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

	// "Try it with demo data" takes the camera to where the four live, unless the user
	// has moved the map since the press.
	onDestroy(
		frameDemoWith(() => {
			const vm = viewport;
			if (!vm) return;
			const since = vm.userMoveCount;
			return () => vm.fitBoundsSettled(DEMO_BOUNDS, {}, since);
		})
	);

	// A live position for a device this page does not list (added after the layout
	// loaded) asks for the list once. The list is the FULL authorised one:
	// a hidden disabled device is known, so it never costs a refresh.
	const unknownWatch = createUnknownDeviceWatch();
	let unknownTimer: ReturnType<typeof setTimeout> | null = null;
	function refreshIfUnknown(): void {
		if (!browser || unknownTimer) return;
		const known = new Set(
			(data.authorizedDevices ?? []).map((d) =>
				deviceRefKey({ serverId: d.serverId, deviceId: d.id })
			)
		);
		const { refresh, waitMs } = unknownWatch.check(
			known,
			Object.keys(get(LiveData).positions ?? {}),
			Date.now()
		);
		if (refresh) askDeviceList();
		if (waitMs !== null)
			unknownTimer = setTimeout(() => {
				unknownTimer = null;
				refreshIfUnknown();
			}, waitMs);
	}
	$: if ($LiveData) refreshIfUnknown();
	onDestroy(() => {
		if (unknownTimer) clearTimeout(unknownTimer);
	});

	// MapWorkspace seeds the selection once from the load-time list; a device that
	// shows up later joins it (enabled ones only, as the seed does). Others keep
	// the user's choices.
	let listed = new Set(
		(data.authorizedDevices ?? []).map((d) =>
			deviceRefKey({ serverId: d.serverId, deviceId: d.id })
		)
	);
	$: for (const d of data.authorizedDevices ?? []) {
		const key = deviceRefKey({ serverId: d.serverId, deviceId: d.id });
		if (listed.has(key)) continue;
		listed.add(key);
		if (!d.disabled && prefs.deviceLooks[key]?.atStart !== false)
			selectedDevices.toggle({ serverId: d.serverId, deviceId: d.id }, true);
	}

	// Define SAFE fallback defaults (Restore this section)

	// Prefer the shared store (populated by Insights or a previous map visit) when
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

	// A camera in the URL is the user's (menu navigation carries it with the trip,
	// urlCarry.ts): the card opens, the frame stays out of its way.
	const hasCamera = Object.values(urlSlice('camera').read(get(page).url)).some((v) => v !== null);
	const frameDrive = createDriveFramer();
	$: if (driveOpen && !hasCamera) frameDrive(viewport, $pointRouteStats, $pointRoutePath);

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

		// A long press or right click on the ground names that spot; a mode that
		// takes the map's clicks keeps them.
		const offPress = onLongPress(m, (at) => {
			if (!get(activeMapMode)) void nameSpot(at.lat, at.lng);
		});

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
			offPress();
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

	// --- Date State --- (Keep t_start, t_end here for binding)
	let t_end: Date = new Date();
	let t_start: Date = subYears(t_end, 1); // Default to last 1 year

	// A link to one device over a period (an import's "Show on map"): its tracks can be
	// older than the default range, and are shown alone.
	const period = parsePeriod(urlSlice('range').read(get(page).url).period);
	if (period) [t_start, t_end] = period;
	onMount(() => {
		if (!period || !link || link.window) return;
		followDevice.set(null);
		selectedDevices.setAll([link.device]);
	});

	// ── Place names: the user's own, on unless switched off ──────────────────
	let placeLabels: PlaceLabels | null = null;
	$: placeLabels?.set($places);

	// ── Fog of war: an overlay (MapTool) over the map's devices and range ─────
	const FOG_TUNING_KEY = 'km_fog_cover_tuning';
	let fogSettings: FogSettings = { ...FOG_DEFAULTS, ...readSavedTuning(FOG_TUNING_KEY) };
	$: writeSavedTuning(FOG_TUNING_KEY, fogSettings);
	let fog: Fog | null = null;
	/** Named on the loading indicator by MapWorkspace, which knows whether the points are on too. */
	let fogLoading = false;
	$: fog?.set(
		trackPointsUrl(
			`${location.protocol}//${location.host}`,
			$selectedDevices,
			t_start,
			t_end,
			DENSITY_FACTOR,
			$tileRevision
		)
	);
	$: fog?.paint(fogSettings);

	// ── Heatmap: an overlay (MapTool) over the map's devices and range ────────
	let heatSettings: HeatTuning = loadHeatTuning();
	$: saveHeatTuning(heatSettings);
	let heat: Heat | null = null;
	let heatStatus: HeatStatus | null = null;
	$: heat?.set($selectedDevices, t_start, t_end, $tileRevision);
	$: heat?.tune(heatSettings);

	// ── Traffic map: an overlay (MapTool) of the device-blind cell statistics ──
	let traffic: Traffic | null = null;
	let trafficLayers: unknown[] = [];
	let trafficState: TrafficState | null = null;
	// ── Travel-time: a mode (MapTool.mode); a click on the empty map is its origin ──
	let travel: TravelTime | null = null;
	let travelLayers: unknown[] = [];
	let travelState: TravelTimeState | null = null;
	let travelMinutes = 20;
	$: travel?.budget(travelMinutes);

	// ── Passes: a mode (MapTool.mode); a click on the empty map is the spot ─────
	// Scoped to the map's own range (setRange) and the shared device selection,
	// which the tab's DevicePanel changes.
	// Its open drive (card and line) shows while the mode is on: the mode ends with
	// the click on the tab, the tool's cleanup only after its layers have faded.
	let passesLayers: unknown[] = [];
	const passes = new PassesController({
		layerConfig: data.layerConfig,
		devices: data.authorizedDevices ?? [],
		viewport: () => viewport,
		// MapWorkspace draws the open drive (point-route line) while the tool is on.
		drawSelected: false,
		onlayers: (l) => (passesLayers = l),
		onloading: (on) => setLayerLoading('Passes', on),
		onspot: () => void afterSpotClick(() => (passesDevicesOpen = false))
	});
	$: passes.setRange(t_start, t_end);
	onDestroy(() => passes.destroy());
	// The tab's device list is folded on entry once devices are selected, and on a
	// spot click, so the results are in view (passesFold); the fold line keeps the
	// selection in sight.
	let passesDevicesOpen = true;
	onDestroy(watchPassesEntry((open) => (passesDevicesOpen = open)));

	// ── What is loading, for the map's own indicator (MapLoadingChip) ─────────
	// Each overlay's loading state as it already keeps it, reported by the name
	// the chip shows. Every line reads only its own layer's state, so it runs
	// when that changes and nowhere else; Passes says so itself (onloading).
	$: setLayerLoading('Heatmap', (heatStatus?.loading ?? 0) + (heatStatus?.queued ?? 0) > 0);
	// Only the foreground prefetches: the warmer runs for minutes over bins no
	// one is looking at, and the indicator would never come down.
	// The cells' prefetch, or the flow that is drawn in their place.
	$: setLayerLoading(
		'Traffic',
		(trafficState?.prefetching ?? 0) > 0 || trafficState?.flow?.status === 'loading'
	);
	$: setLayerLoading('Travel-time', travelState?.loading ?? false);
	// The reports end with the page: the store outlives it, and a layer left
	// mid-load would otherwise name itself on the next map.
	onDestroy(() => {
		setLayerLoading('Heatmap', false);
		setLayerLoading('Traffic', false);
		setLayerLoading('Travel-time', false);
	});

	// Their endpoints (h3 cells, reachability) answer 403 without a device grant.
	const STATS_TOOL_NAMES = new Set(['traffic', 'travel']);
	const trafficLink = trafficUrl(trafficShow);
	let tools: MapTool[];
	$: tools = [
		{
			name: 'fog',
			label: 'Fog of war',
			icon: 'cloud',
			buildings3d: false,
			// The tuner is dev-only: no controls otherwise.
			controls: import.meta.env.DEV ? fogControls : undefined,
			onmapready: (m, _container, dark) => {
				const f = mountFog(m, fogSettings, dark, (on) => (fogLoading = on));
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
			rank: 1,
			buildings3d: false,
			dim: heatSettings.dim,
			darkGround: true,
			legend: {
				measure: 'Tracks per pixel',
				gradient: heatScale(heatSettings.ramp),
				minLabel: '1',
				maxLabel: 'most'
			},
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
		},
		{
			name: 'traffic',
			label: 'Traffic map',
			icon: 'grid_on',
			rank: 2,
			url: trafficLink,
			buildings3d: false,
			darkGround: $trafficShow === 'flow',
			layerConfigs: trafficLayers,
			legend: {
				measure: $trafficShow === 'flow' ? 'Usual speed (km/h)' : legendMeasure($colorMode),
				gradient: TURBO_GRADIENT,
				minLabel: '0',
				maxLabel:
					$trafficShow === 'flow' ? legendMax('speed', 0) : legendMax($colorMode, $accelThresh),
				note: $trafficShow === 'flow' ? 'Strokes move as cars usually drive' : undefined
			},
			controls: trafficControls,
			overlay: trafficOverlay,
			onmapready: (m) => {
				const t = mountTraffic(
					m,
					data.h3Mode,
					(l) => (trafficLayers = l),
					(st) => (trafficState = st)
				);
				traffic = t;
				return () => {
					t.destroy();
					traffic = null;
					trafficLayers = [];
					trafficState = null;
				};
			}
		},
		{
			name: 'travel',
			label: 'Travel-time',
			icon: 'water_drop',
			rank: 4,
			mode: 'travelTime',
			layerConfigs: travelLayers,
			controls: travelControls,
			legend:
				travelState?.stats && travelState.stats.cellCount > 0
					? {
							measure: 'Travel time (minutes)',
							gradient: TURBO_GRADIENT,
							minLabel: '0 min',
							maxLabel: `${travelState.minutes} min`,
							hint: 'H3 res-10 flood fill (~114 m cells). Only expands into cells with historical GPS data, no data = wall.'
						}
					: null,
			onmapready: (m) => {
				const t = mountTravelTime(
					m,
					travelMinutes,
					(l) => (travelLayers = l),
					(st) => (travelState = st)
				);
				travel = t;
				return () => {
					t.destroy();
					travel = null;
					travelLayers = [];
					travelState = null;
				};
			}
		},
		{
			name: 'passes',
			label: 'Passes',
			icon: 'pin_drop',
			mode: 'passes',
			tab: true,
			layerConfigs: passesLayers,
			controls: passesControls,
			onmapready: (m) => passes.attach(m, true)
		},
		{
			name: 'places',
			label: 'Place names',
			icon: 'label',
			on: true,
			onmapready: (m) => {
				const l = mountPlaceLabels(m);
				l.set($places);
				placeLabels = l;
				return () => {
					l.destroy();
					placeLabels = null;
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
	{prefs}
	{disabledCount}
	bind:t_start
	bind:t_end
	{initialViewState}
	layers={{ pointRoute: driveOpen || $passesMode }}
	{fogLoading}
	tools={$statsAccess ? tools : tools.filter((t) => !STATS_TOOL_NAMES.has(t.name))}
	bind:viewport
	onmapready={setupMap}
>
	{#snippet overlayExtras(m)}
		{#if !m && (!data.authorizedDevices || data.authorizedDevices.length === 0)}
			<p class="no-devices-message">No authorized devices found for this user.</p>
		{/if}
		<VehicleGauges />
		{#if $statsAccess && $fupostaVisible}
			<MapRouteStrip on:hide={() => fupostaVisible.set(false)} />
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

{#snippet trafficControls()}
	<TrafficControls
		h3Mode={data.h3Mode}
		view={trafficState}
		ontoggleplay={() => traffic?.togglePlay()}
	/>
{/snippet}

{#snippet trafficOverlay()}
	{#if trafficState}<TrafficOverlay view={trafficState} onunpin={() => traffic?.unpin()} />{/if}
{/snippet}

{#snippet travelControls()}
	<TravelTimeControls bind:budget={travelMinutes} view={travelState} />
{/snippet}

{#snippet passesControls()}
	<!-- The shared selector, as a fold step of the tab's column: the date range
	     already tops the panel above it (MapWorkspace), so the panel hides its own. -->
	<DevicePanel
		devices={visibleDevices}
		serverNames={data.serverNames ?? {}}
		{prefs}
		{disabledCount}
		showRange={false}
		bind:t_start
		bind:t_end
		bind:open={passesDevicesOpen}
	/>
	<PassesPanel ctrl={passes} />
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
		background: var(--km-paper-veil);
		padding: 20px;
		border-radius: 5px;
		z-index: 10;
		font-size: 1.2em;
		color: var(--km-paper-title);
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
		background: var(--km-glass-black);
		color: var(--km-text-strong);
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
