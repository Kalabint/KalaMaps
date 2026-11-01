<script lang="ts">
	import { onMount } from 'svelte';
	import { get } from 'svelte/store';
	import { browser } from '$app/environment';
	import { page } from '$app/stores';
	import { formatPeriod, parsePeriod, urlSlice } from '$lib/utils/urlState';
	import { deviceRefKey } from '$lib/deviceRef';
	import type maplibregl from 'maplibre-gl';
	import {
		STATS_TOOLS,
		lastStatsTool,
		rememberStatsTool,
		statsMenuRequest
	} from '$lib/components/stats/tools';
	import MapWorkspace from '$lib/components/map/MapWorkspace.svelte';
	import DevicePanel from '$lib/components/map/DevicePanel.svelte';
	import StatsPanel from '$lib/components/stats/StatsPanel.svelte';
	import TrackRange from '$lib/components/stats/TrackRange.svelte';
	import FogTuner from '$lib/components/stats/FogTuner.svelte';
	import { selectedDevices, selectStartDevice } from '$lib/stores/devices';
	import { showDisabledDevices } from '$lib/stores/ui';
	import { setDeviceOrder } from '$lib/utils/deviceColor';
	import { getInitialViewState } from '$lib/utils/viewStateUrl';
	import { DENSITY_FACTOR, trackPointsUrl } from '$lib/utils/trackPoints';
	import {
		FOG_DEFAULTS,
		fogPaint,
		veilBackdrop,
		veilPaint,
		type FogSettings
	} from '$lib/utils/fogLayer';
	import { createSourceSwap, type SourceSwap } from '$lib/utils/sourceSwap';
	import { dayLabel } from '$lib/utils/dayLabel';
	import { USER_PREFS_DEFAULTS } from '$lib/userPrefs';
	import type { DeviceRef } from '$lib/deviceRef';
	import type { FrontendDevice } from '../../layout-helpers';
	import type { SessionUser } from '$lib/types';

	interface PageData {
		user: SessionUser;
		mapDefaults: { latitude: number; longitude: number; zoom: number };
		authorizedDevices?: FrontendDevice[];
		serverNames?: Record<string, string>;
	}
	export let data: PageData;

	// ── Devices and range, as route analysis ─────────────────────────────────────
	const tripUrl = urlSlice('trip');
	const rangeUrl = urlSlice('range');
	const now = new Date();
	const linkedPeriod = parsePeriod(rangeUrl.read(get(page).url).period);
	let t_start: Date =
		linkedPeriod?.[0] ?? new Date(now.getFullYear() - 1, now.getMonth(), now.getDate());
	let t_end: Date = linkedPeriod?.[1] ?? now;
	$: hideDisabledPref = (data.user?.prefs ?? USER_PREFS_DEFAULTS).hideDisabledDevices;
	$: visibleDevices = (data.authorizedDevices ?? []).filter(
		(d) => !hideDisabledPref || $showDisabledDevices || !d.disabled
	);
	$: setDeviceOrder(
		(data.authorizedDevices ?? []).map((d) => ({ serverId: d.serverId, deviceId: d.id }))
	);
	$: disabledCount = hideDisabledPref
		? (data.authorizedDevices ?? []).filter((d) => d.disabled).length
		: 0;
	function selectAll(e: CustomEvent<DeviceRef[]>): void {
		selectedDevices.setAll(e.detail);
	}
	// Opens on the URL's device, else the main device (Pulse's star); leaving
	// puts the previous selection back.
	let mounted = false;
	onMount(() => {
		const restore = selectStartDevice(
			[tripUrl.read(get(page).url).device, data.user?.prefs?.mainDevice],
			(data.authorizedDevices ?? []).map((d) => ({ serverId: d.serverId, deviceId: d.id }))
		);
		mounted = true;
		return restore;
	});
	// The range always; `device` only for a single ticked device, since it names
	// one, and never cleared (urlState.ts).
	$: if (mounted) rangeUrl.write({ period: formatPeriod(t_start, t_end) });
	$: if (mounted && $selectedDevices.length === 1)
		tripUrl.write({ device: deviceRefKey($selectedDevices[0]) });

	// ── Tool menu (see stats/tools.ts) ───────────────────────────────────────────
	const TOOL = STATS_TOOLS.find((t) => t.href === '/statistics/fog')!;
	let menuOpen = false;
	if (browser) {
		menuOpen = lastStatsTool() === null;
		rememberStatsTool(TOOL.href);
	}
	$: if (browser && $statsMenuRequest > 0) {
		menuOpen = !menuOpen;
		statsMenuRequest.set(0);
	}
	let filtersOpen = true;

	const initialViewState = getInitialViewState({
		longitude: data.mapDefaults.longitude,
		latitude: data.mapDefaults.latitude,
		zoom: data.mapDefaults.zoom,
		pitch: 0,
		bearing: 0
	});

	// ── The fog: a MapLibre heatmap over the track tiles (fogLayer.ts) ───────────
	/** The track tiles' MVT layer (queries/mvt.ts). */
	const SOURCE_LAYER = 'base_features';
	/** Full veil while no heatmap is shown: before the first tiles, and without devices.
	 * A background layer has no source, so it draws with the style's first frame. */
	const VEIL = 'fog-veil';
	const TUNING_KEY = 'km_fog_tuning';

	function loadTuning(): FogSettings {
		try {
			const saved = JSON.parse(localStorage.getItem(TUNING_KEY) ?? 'null');
			return saved ? { ...FOG_DEFAULTS, ...saved } : FOG_DEFAULTS;
		} catch {
			return FOG_DEFAULTS;
		}
	}
	let settings: FogSettings = browser ? loadTuning() : FOG_DEFAULTS;
	$: if (browser) localStorage.setItem(TUNING_KEY, JSON.stringify(settings));

	/** Set on style.load, before any basemap tile draws; 'load' fires after a complete render. */
	let map: maplibregl.Map | null = null;
	let fog: SourceSwap | null = null;
	function onMapReady(m: maplibregl.Map): () => void {
		const ready = () => {
			m.addLayer({
				id: VEIL,
				type: 'background',
				paint: veilPaint(settings) as maplibregl.BackgroundLayerSpecification['paint']
			});
			fog = createSourceSwap(m, {
				id: 'fog',
				layer: { type: 'heatmap', 'source-layer': SOURCE_LAYER },
				paint: fogPaint(settings),
				opacity: 'heatmap-opacity',
				maxzoom: 19,
				onshown: (shown) => m.setLayoutProperty(VEIL, 'visibility', shown ? 'none' : 'visible')
			});
			map = m;
		};
		if (m.isStyleLoaded()) ready();
		else m.once('style.load', ready);
		return () => {
			m.off('style.load', ready);
			fog?.destroy();
			fog = null;
			map = null;
		};
	}

	$: tiles = browser
		? trackPointsUrl(
				`${location.protocol}//${location.host}`,
				$selectedDevices,
				t_start,
				t_end,
				DENSITY_FACTOR
			)
		: '';
	$: fog?.set(tiles);
	$: if (map) {
		fog?.paint(fogPaint(settings));
		for (const [k, v] of Object.entries(veilPaint(settings))) map.setPaintProperty(VEIL, k, v);
	}
</script>

<svelte:head>
	<title>KalaMaps - Statistics · Fog of war</title>
</svelte:head>

<MapWorkspace
	devices={visibleDevices}
	buildings3d={false}
	serverNames={data.serverNames ?? {}}
	prefs={data.user?.prefs ?? USER_PREFS_DEFAULTS}
	{disabledCount}
	bind:t_start
	bind:t_end
	{initialViewState}
	mapBackground={veilBackdrop(settings)}
	layers={{
		tracks: 'off',
		live: false,
		pointRoute: false,
		plannedRoute: false,
		prediction: false
	}}
	statsMenuHref={TOOL.href}
	bind:statsMenuOpen={menuOpen}
	filters={controlPanel}
	statsPanel={controlPanel}
	{filterSummary}
	bind:filtersOpen
	onmapready={onMapReady}
/>

{#snippet filterSummary()}
	{`${$selectedDevices.length} device${$selectedDevices.length === 1 ? '' : 's'} · ${dayLabel(t_start)} – ${dayLabel(t_end)}`}
{/snippet}

{#snippet controlPanel()}
	<StatsPanel>
		<div class="fog-head">
			<span class="fhint">Tick devices: the map clears where they have been in the range.</span>
		</div>
		<DevicePanel
			devices={visibleDevices}
			serverNames={data.serverNames ?? {}}
			prefs={data.user?.prefs ?? USER_PREFS_DEFAULTS}
			{disabledCount}
			colorDots
			searchable
			on:setAll={selectAll}
			on:setNone={() => selectedDevices.clear()}
		/>
		<TrackRange bind:t_start bind:t_end />
		<FogTuner bind:settings />
	</StatsPanel>
{/snippet}

<style>
	.fog-head {
		padding: 14px;
	}
	.fog-head .fhint {
		padding: 0;
	}
	@media (max-width: 1023px) {
		.fog-head {
			padding: 0 0 10px;
		}
	}
</style>
