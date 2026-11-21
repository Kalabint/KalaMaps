<!--
  PROTOTYPE: click a spot, list every drive that passed there in a time range.
  A thin host of the shared Passes implementation ($lib/components/passes, also
  the /map `passes` tool): this page owns its map, date range and device
  controls; the query, list, marks and drawing are the controller's.
-->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import { browser } from '$app/environment';
	import { subYears } from 'date-fns';
	import type maplibregl from 'maplibre-gl';
	import MapShell from '$lib/components/map/MapShell.svelte';
	import DeckGLOverlay from '$lib/components/map/DeckGLOverlay.svelte';
	import SidebarLayout from '$lib/components/SidebarLayout.svelte';
	import BottomMenu from '$lib/components/BottomMenu.svelte';
	import DevicePanel, { listDevices } from '$lib/components/map/DevicePanel.svelte';
	import PointRoutePanel from '$lib/components/map/PointRoutePanel.svelte';
	import PassesPanel from '$lib/components/passes/PassesPanel.svelte';
	import { PassesController } from '$lib/components/passes/passes.svelte';
	import { ViewportManager } from '$lib/utils/viewport/ViewportManager';
	import { getInitialViewState } from '$lib/utils/viewStateUrl';
	import { viewStateStore } from '$lib/stores/viewState';
	import { selectedDevices } from '$lib/stores/devices';
	import { showDisabledDevices } from '$lib/stores/ui';
	import { clearPointRoute, destroyPointRoute } from '$lib/stores/pointRoute';
	import type { ZoomBracketRange } from '$lib/utils/follow/trackLod';
	import { USER_PREFS_DEFAULTS } from '$lib/userPrefs';
	import type { FrontendDevice } from '../../layout-helpers';
	import type { SessionUser } from '$lib/types';

	interface PageData {
		user: SessionUser;
		layerConfig: ZoomBracketRange[];
		devices: FrontendDevice[];
		serverNames?: Record<string, string>;
		mapDefaults: { latitude: number; longitude: number; zoom: number };
	}
	let { data }: { data: PageData } = $props();

	let vm = $state<ViewportManager | null>(null);
	// svelte-ignore state_referenced_locally
	const passes = new PassesController({
		layerConfig: data.layerConfig,
		devices: data.devices,
		viewport: () => vm
	});

	// ── Query inputs ──────────────────────────────────────────────────────────
	const now = new Date();
	let tStart = $state(subYears(now, 1));
	let tEnd = $state(now);
	$effect(() => passes.setRange(tStart, tEnd));

	let prefs = $derived(data.user?.prefs ?? USER_PREFS_DEFAULTS);
	let listing = $derived(listDevices(data.devices, prefs, $showDisabledDevices));
	// First map surface fills the selection (devices.ts seedOnce); later ones leave it.
	$effect(() => {
		selectedDevices.seedOnce(
			listing.devices.map((d) => ({ serverId: d.serverId, deviceId: d.id }))
		);
	});

	// ── Map ───────────────────────────────────────────────────────────────────
	const startView = () => ({
		longitude: data.mapDefaults.longitude,
		latitude: data.mapDefaults.latitude,
		zoom: data.mapDefaults.zoom,
		pitch: 0,
		bearing: 0
	});
	const initialViewState = browser ? getInitialViewState(startView()) : startView();
	$viewStateStore = initialViewState;

	function setupMap(m: maplibregl.Map): () => void {
		vm = new ViewportManager(m, initialViewState, { engageZoomMin: 15 });
		m.getCanvas().style.cursor = 'crosshair';
		const detach = passes.attach(m);
		return () => {
			detach();
			vm?.destroy();
			vm = null;
		};
	}

	onDestroy(() => {
		passes.destroy();
		destroyPointRoute();
		clearPointRoute();
	});
</script>

<svelte:head><title>Passes (prototype)</title></svelte:head>

<MapShell {initialViewState} onmapready={setupMap}>
	{#snippet overlay(map)}
		{#if map}
			<DeckGLOverlay {map} layerConfigs={passes.layers} picking={false} />
		{/if}
	{/snippet}

	<SidebarLayout panelOpen={true} scrollablePanel={true}>
		{#snippet header()}
			<div class="head">
				<span class="material-icons">pin_drop</span>
				<span class="sidebar-title">Passes here</span>
				<span class="proto">prototype</span>
			</div>
		{/snippet}

		{#snippet panel()}
			<DevicePanel
				devices={listing.devices}
				serverNames={data.serverNames ?? {}}
				{prefs}
				disabledCount={listing.disabledCount}
				bind:t_start={tStart}
				bind:t_end={tEnd}
				onpick={(ref) => selectedDevices.setAll([ref])}
				open={false}
			/>
			<PassesPanel ctrl={passes} />
		{/snippet}

		{#snippet dock()}
			<PointRoutePanel devices={data.devices} />
		{/snippet}

		{#snippet bottom()}
			<BottomMenu anchored />
		{/snippet}
	</SidebarLayout>
</MapShell>

<style>
	.head {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 0 4px;
	}
	.proto {
		margin-left: auto;
		font-size: 11px;
		color: #fbbf24;
		border: 1px solid #fbbf24;
		border-radius: 4px;
		padding: 0 5px;
	}
</style>
