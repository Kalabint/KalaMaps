<script module lang="ts">
	import type { Snippet } from 'svelte';
	import type * as maplibregl from 'maplibre-gl';
	import type { MapMode } from '$lib/stores/ui';
	import type { LegendSpec } from '$lib/utils/mapLegend';

	/**
	 * One overlay a page offers over the map: what a page hands MapWorkspace for
	 * itself (the props of the same names), under a name. `buildings3d: false`
	 * turns the basemap's extruded buildings off while the tool is on; with
	 * several backgrounds, the first enabled tool's wins.
	 *
	 * A tool's deck layers answer their own pointer events (deck's onHover and
	 * onClick in their props; an onClick returning true keeps the click from the
	 * map's modes). While a mode holds the click (mapClickHeld) they are not
	 * pickable, so they answer nothing and the click goes to the mode.
	 */
	export type MapTool = {
		/** Its token in the `layers` URL key. */
		name: string;
		/** On unless the URL says otherwise. */
		on?: boolean;
		label: string;
		/** A Material icon name. */
		icon: string;
		/**
		 * It colours the roads with a meaning of its own, so it goes with no other
		 * that has a rank (layerRules.ts). Without one it goes with any.
		 */
		rank?: number;
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		layerConfigs?: any[];
		onmapready?: (
			map: maplibregl.Map,
			container: HTMLDivElement,
			darkening: Darkening
		) => (() => void) | void;
		/**
		 * A mode that takes the empty-map click (ui.ts MAP_MODES). The tool's mount
		 * turns it on, which turns the others off; another mode taking the click
		 * switches the tool off, and its teardown releases the mode.
		 */
		mode?: MapMode;
		/** How dark it wants the map, 0..1, while it is on. The darkest request is drawn once (darkening.ts). */
		dim?: number;
		buildings3d?: boolean;
		/** It draws light on the ground: the map is dark under it (darkening.ts). */
		darkGround?: boolean;
		/** Shown under its row in the Layers panel while it is on (a tab tool: as its tab's panel). */
		controls?: Snippet;
		/**
		 * The tool is a tab: a button of its own in the panel header opens a panel of
		 * its own, showing `controls` (the other panels close), and switches the tool
		 * on; leaving the tab (another panel, or the button again) switches it off.
		 * It has no row in the Layers panel. Its `layers` URL token still says it is
		 * on, so a URL with it opens the tab.
		 */
		tab?: boolean;
		/**
		 * Its colour scale, as data (mapLegend.ts): put on the map while the tool is
		 * on and taken off when it is not. Null while there is nothing to read the
		 * scale against; a changing one just returns a new spec.
		 */
		legend?: Pick<
			LegendSpec,
			'measure' | 'gradient' | 'minLabel' | 'maxLabel' | 'note' | 'hint'
		> | null;
		/** Drawn over the map while it is on: cards. */
		overlay?: Snippet;
		/** Its own key in the URL (urlState.ts). */
		url?: ToolUrl;
	};
</script>

<script lang="ts">
	/**
	 * The map surface every map page is a mode of.
	 *
	 * /map, /trip-replay and /insights/route-analysis are one workspace: the
	 * same maplibre canvas, the same deck overlay, the same device list, the same
	 * route planner. Built three times they diverge, and the divergence is not
	 * cosmetic: picking was left armed on one page and not another, which cost
	 * that page its map clicks entirely, and the routing toggle was written twice
	 * with two different sets of side effects.
	 *
	 * What a page still owns is what it is FOR: its deck layers, its own overlay
	 * furniture and its own side panel. Everything else is here.
	 *
	 * Panels are stacked in one slot, devices > layers > the page's own, because
	 * the sidebar is one column: opening the device list over an analysis panel is
	 * a replacement, not a second column. The device panel holds the date range.
	 *
	 * Tools: the overlays a page offers over this map (MapTool). The Layers panel
	 * lists the track cloud and the page's tools, the `layers` URL key holds which
	 * are on (layerSet), and layerRules.ts which of them go together. An enabled tool is mounted as a page
	 * is: its onmapready runs once the map is up, its cleanup when the map goes,
	 * or once its layers have faded out after it is switched off (fade.ts: its
	 * MapLibre layers through the map it was given, its deck layers in
	 * DeckGLOverlay). Switched on again during that fade, it fades back in with
	 * nothing mounted twice. Order: deck draws in a style layer of its own, which
	 * deck moves back to the end of the style on every style change
	 * (resolveLayerGroups), so a MapLibre layer a tool adds stays below
	 * `deck-maplibre-layer-group-last`. A tool's deck layers sit above the track cloud and
	 * below the shared groups, the live trail among them.
	 */
	import MapShell from '$lib/components/map/MapShell.svelte';
	import DeckGLOverlay from '$lib/components/map/DeckGLOverlay.svelte';
	import RouteEndpointMarkers from '$lib/components/map/RouteEndpointMarkers.svelte';
	import LiveDeviceMarkers from '$lib/components/map/LiveDeviceMarkers.svelte';
	import RouteInfoPanel from '$lib/components/map/RouteInfoPanel.svelte';
	import TopBar from '$lib/components/TopBar.svelte';
	import SidebarLayout, { sidebarCover } from '$lib/components/SidebarLayout.svelte';
	import DevicePanel from '$lib/components/map/DevicePanel.svelte';
	import TrackRange from '$lib/components/insights/TrackRange.svelte';
	import BottomMenu from '$lib/components/BottomMenu.svelte';
	import InsightsMenuSheet from '$lib/components/insights/InsightsMenuSheet.svelte';
	import InsightsFrame from '$lib/components/insights/InsightsFrame.svelte';
	import { selectedDevices, selectedDeviceKeys } from '$lib/stores/devices';
	import { tileRevision } from '$lib/utils/trackTiles';
	import { loadDeviceDetails } from '$lib/stores/deviceInfo';
	import { deviceRefKey, type DeviceRef } from '$lib/deviceRef';
	import {
		routingMode,
		fupostaVisible,
		pointRouteMode,
		activeMapMode,
		mapClickHeld,
		setMapMode
	} from '$lib/stores/ui';
	import { statsAccess } from '$lib/stores/statsAccess';
	import { layerSet, tripHref, urlSlice, type ToolUrl } from '$lib/utils/urlState';
	import { startSelection } from '$lib/utils/deviceLooks';
	import { switchLayer, tidyLayers } from '$lib/utils/layerRules';
	import {
		clearPointRoute,
		pointRouteError,
		pointRouteLoading,
		pointRouteStats,
		selectPointRoute,
		TRIP_GAP_S
	} from '$lib/stores/pointRoute';
	import { setLayerLoading } from '$lib/stores/mapLoading';
	import { tilePoints, tileTrip } from '$lib/utils/tileTrail';
	import {
		pulse,
		ringAt,
		startPulse,
		stopPulse,
		TRAIL_MS,
		RUN_MS,
		type PulseSegment,
		type PulseTrip
	} from '$lib/utils/clickPulse';
	import { speedColorKmh } from '$lib/utils/colormap';
	import {
		buildTrackPointsConfig,
		pointRouteTarget,
		trackPointsUrl,
		DENSITY_FACTOR,
		type TrackColor
	} from '$lib/utils/trackPoints';
	import {
		CASING_COLOR,
		CASING_WIDTH,
		CORE_WIDTH,
		predictionLayers,
		trackLineLayers
	} from '$lib/utils/trackLine';
	import { markerLayer } from '$lib/utils/mapMarker';
	import { alarmLayer, alarmsAt, createAlarmPopup, placed } from '$lib/utils/alarmMarks';
	import { buildTrackSegments } from '$lib/utils/follow/pathClick';
	import { pointRoutePath, type TrackPoint } from '$lib/stores/pointRoute';
	import { chevronConfig } from '$lib/utils/chevronLayer';
	import { browser } from '$app/environment';
	import { DataFilterExtension } from '@deck.gl/extensions';
	import { afterNavigate } from '$app/navigation';
	import { page } from '$app/state';
	import {
		followDevice,
		routeLayerData,
		futurePathData,
		futurePathForecast,
		scatterplot_data,
		pendingTrail_data,
		followPoint,
		trailSeconds,
		type PathHop,
		type ScatterEntry
	} from '$lib/stores/shared';
	import {
		LiveData,
		deviceData,
		type TraccarPosition,
		type TraccarDevice
	} from '$lib/stores/shared';
	import PointRoutePanel from '$lib/components/map/PointRoutePanel.svelte';
	import { ViewportManager } from '$lib/utils/viewport/ViewportManager';
	import { AddressSearchControl } from '$lib/utils/addressSearchControl';
	import { darkBackdrop, mountDarkening, type Darkening, groundHold } from '$lib/utils/darkening';
	import { mapDark } from '$lib/theme';
	import { layerScope, type LayerScope } from '$lib/utils/fade';
	import { viewStateStore } from '$lib/stores/viewState';
	import { updateURL } from '$lib/utils/viewStateUrl';
	import { openTRCWebSocket } from '$lib/utils/live/traccar_ws';
	import { processData } from '$lib/utils/live/dataProcessing';
	import { startLiveBackfill } from '$lib/utils/live/liveBackfill';
	import { updateFuturePath, clearFuturePath, mapLine } from '$lib/utils/future_path.js';
	import { anchorPrediction, leadIn } from '$lib/utils/flybyCorridor';
	import { KNOTS_TO_KMH } from '$lib/shared/units';
	import '$lib/utils/live/deviceFollower'; // wake-lock on follow (side-effect)
	import { escStopsFollow } from '$lib/utils/follow/escStopsFollow';
	import { handleMapClick } from '$lib/utils/osrm_router.js';
	import { get } from 'svelte/store';
	import { onDestroy, onMount, untrack } from 'svelte';
	import MapLegendStack from '$lib/components/map/MapLegendStack.svelte';
	import MapLoadingChip from '$lib/components/map/MapLoadingChip.svelte';
	import DeviceCard from '$lib/components/map/DeviceCard.svelte';
	import {
		cardCover,
		cardCoverTop,
		coveredBottom,
		dockDefaultHeight
	} from '$lib/utils/cardPlacement';
	import { addLegend, type LegendHandle } from '$lib/utils/mapLegend';
	import { USER_PREFS_DEFAULTS, type UserPrefs } from '$lib/userPrefs';

	type MapLike = maplibregl.Map;

	let {
		devices = [],
		serverNames = {},
		prefs = USER_PREFS_DEFAULTS,
		disabledCount = 0,
		t_start = $bindable(),
		t_end = $bindable(),
		initialViewState,
		layerConfigs = [],
		layers = {},
		picking = undefined,
		panelTitle = null,
		scrollablePanel = false,
		insightsMenuHref = null,
		insightsMenuOpen = $bindable(false),
		insightsBusy = false,
		driveArriving = false,
		mapBackground,
		buildings3d = true,
		viewport = $bindable(null),
		onmapready = undefined,
		pointRouteLine = null,
		onfeatureclick = undefined,
		overlayExtras = undefined,
		panelContent = undefined,
		dock = undefined,
		foldDriveCard = false,
		filters = undefined,
		filterSummary = undefined,
		insightsPanel = undefined,
		filtersOpen = $bindable(true),
		trackDevices = undefined,
		trackColor = 'speed',
		tools = [],
		fogLoading = false
	}: {
		devices?: {
			serverId: string;
			deviceId?: number;
			id?: number;
			name?: string;
			uniqueId?: string;
			disabled?: boolean;
			category?: string;
		}[];
		serverNames?: Record<string, string>;
		/** The viewer's own UI preferences, relayed to DevicePanel for the row keys. */
		prefs?: UserPrefs;
		/** Devices the hideDisabledDevices pref can hide; >0 shows the panel's override. */
		disabledCount?: number;
		t_start: Date;
		t_end: Date;
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		initialViewState?: any;
		/** Only what is this page's own. Everything shared is a group below. */
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		layerConfigs?: any[];
		/**
		 * Which shared layer groups to mount. Every one reads a shared store, so a
		 * page declares what it wants rather than rebuilding the config. Omitted
		 * means the whole map: this component IS the map surface.
		 *
		 * tracks 'auto' draws the point cloud while point-route mode is on or a
		 * device is followed, which is when there is a reason to look at it.
		 * Omitted, the Layers panel's Tracks row decides ('always' or 'off').
		 */
		layers?: {
			tracks?: 'always' | 'auto' | 'off';
			pointRoute?: boolean;
			plannedRoute?: boolean;
			prediction?: boolean;
			live?: boolean;
		};
		/**
		 * Whether deck should pick. Undefined means "only while point-route mode is
		 * on", which is the only thing the shared layers are picked for, or while an
		 * enabled tool has a pickable deck layer; a page with its own pickable layers
		 * passes true. Leaving it on costs the page its map clicks: deck reads pixels
		 * synchronously inside pointerdown and a slow read outruns the 5000 ms tap
		 * window.
		 */
		picking?: boolean;
		/** Heading shown above the page's own panel content. */
		panelTitle?: string | null;
		scrollablePanel?: boolean;
		/** Renders the insights tool sheet over the bottom menu when set. */
		insightsMenuHref?: string | null;
		insightsMenuOpen?: boolean;
		/** InsightsFrame's busy. */
		insightsBusy?: boolean;
		/** The page's link names a drive that is not asked for yet, the server's markup included. */
		driveArriving?: boolean;
		/** MapShell's background. */
		mapBackground?: string;
		/** MapShell's buildings3d. */
		buildings3d?: boolean;
		/** The live group's camera (follow sessions); null until the map is ready. */
		viewport?: ViewportManager | null;
		/** Called once the map is ready. Return a cleanup fn that runs on destroy. */
		onmapready?: (map: MapLike, container: HTMLDivElement) => (() => void) | void;
		/** Drawn in place of $pointRoutePath when set: the page's viewport-refined copy of the trip. */
		pointRouteLine?: TrackPoint[] | null;
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		onfeatureclick?: (e: any) => void;
		overlayExtras?: Snippet<[MapLike | null]>;
		panelContent?: Snippet;
		/** Docked under the map, which resizes to the space above it. */
		dock?: Snippet;
		/**
		 * On a phone the drive card starts folded to one line, and the band takes all
		 * the map's third leaves while a card is there.
		 */
		foldDriveCard?: boolean;
		/**
		 * A filter bar over the map in place of the top bar and sidebar (the
		 * insights layout, InsightsFrame).
		 */
		filters?: Snippet;
		/** InsightsFrame's summary and filtersOpen. */
		filterSummary?: Snippet;
		/** InsightsFrame's panel. */
		insightsPanel?: Snippet;
		filtersOpen?: boolean;
		/** The fog of war waits for tiles of the view (the /map page's tool). */
		fogLoading?: boolean;
		/** The devices the track cloud draws, instead of the shared selection. */
		trackDevices?: DeviceRef[];
		/** The track cloud's colouring (buildTrackPointsConfig). */
		trackColor?: TrackColor;
		/** The overlays the Layers panel offers, in its order; the `layers` URL key says which are on. */
		tools?: MapTool[];
	} = $props();

	let devicePanelOpen = $state(false);
	let sidebarEl = $state<HTMLDivElement>();
	let layersPanelOpen = $state(false);
	let isInitialized = $state(false);
	let isMobileView = $state(false);
	let viewportH = $state(800);
	// A full-width band. Desktop: 36% of the height, 260-420 px, and the sidebar
	// column shortens above it. Mobile: 34% (45% framed), sitting on the BottomMenu,
	// less where the map would get under a third of the height (dockDefaultHeight).
	let framed = $derived(filters !== undefined);
	let frameTop = $state(0);
	// The floor of the phone's insights layout: the menu plus the drive dock above it.
	let frameBottom = $state(0);
	let menuH = $derived(isMobileView ? (framed ? frameBottom : 56) : 0);
	// Dragging the band's top edge overrides that; both keep 120 px of band and of
	// map. Stored in localStorage km_dock_h; a double-click on the edge resets it.
	const DOCK_H_KEY = 'km_dock_h';
	const DOCK_MIN_H = 120;
	const MAP_MIN_H = 120;
	let dockUserH = $state<number | null>(null);
	let dockDefaultH = $derived(
		dockDefaultHeight(
			foldDriveCard && isMobileView && menuH > 56
				? Infinity
				: isMobileView
					? Math.max(200, Math.round(viewportH * (framed ? 0.45 : 0.34)))
					: Math.min(420, Math.max(260, Math.round(viewportH * 0.36))),
			// Between the header and the bottom menu (56 px, phone only).
			viewportH - frameTop - (isMobileView ? 56 : 0),
			// What the drive card takes of that, above the menu.
			isMobileView ? menuH - 56 : 0,
			DOCK_MIN_H
		)
	);
	let dockH = $derived(
		dockUserH === null
			? dockDefaultH
			: Math.round(
					Math.min(viewportH - frameTop - MAP_MIN_H - menuH, Math.max(DOCK_MIN_H, dockUserH))
				)
	);
	let dockDrag = $state<{ y: number; h: number } | null>(null);
	function dockGrab(e: PointerEvent) {
		dockDrag = { y: e.clientY, h: dockH };
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
	}
	function dockMove(e: PointerEvent) {
		if (dockDrag) dockUserH = dockDrag.h + (dockDrag.y - e.clientY);
	}
	function dockDrop() {
		if (!dockDrag) return;
		dockDrag = null;
		localStorage.setItem(DOCK_H_KEY, String(dockH));
	}
	function dockReset() {
		dockUserH = null;
		localStorage.removeItem(DOCK_H_KEY);
	}
	let frameLeft = $state(0);
	let railW = $derived(framed ? frameLeft : 0);

	// deviceData names the devices this surface was given: the live layer skips ids
	// it lacks (dataProcessing.ts) and the trip card reads its device name here.
	// Keyed by deviceRefKey: a device shows once it has live data, whatever its server.
	$effect(() => {
		const names: Record<string, TraccarDevice & { category?: string }> = {};
		for (const d of devices) {
			const id = (d.id ?? d.deviceId) as number;
			const { name, category } = d;
			names[deviceRefKey({ serverId: d.serverId, deviceId: id })] = { id, name, category };
		}
		deviceData.set(names);
	});

	// ── What is switched on (the Layers panel, the `layers` URL key) ─────────────
	/** The track cloud's row; on unless the URL says otherwise. */
	const TRACKS = 'tracks';
	const TRACKS_RULE = { name: TRACKS, rank: 3 };
	const rules = () => [TRACKS_RULE, ...tools];
	const layerUrl = () =>
		layerSet(
			[TRACKS, ...tools.map((t) => t.name)],
			[TRACKS, ...tools.filter((t) => t.on).map((t) => t.name)]
		);
	/** What an address switches on; `tidied` when it names layers that do not go together. */
	function readLayers(url?: URL): { on: Set<string>; tidied: boolean } {
		const named = layerUrl().read(url);
		const on = tidyLayers(named, rules());
		return { on, tidied: on.size !== named.size };
	}
	// The server reads the page's URL, so that it renders the layers the browser
	// hydrates; in the browser the address bar is ahead of page.url.
	const arrival = readLayers(browser ? undefined : page.url);
	let layersOn = $state(arrival.on);
	// Once, at arrival: the page's stores are set before its tools mount.
	untrack(() => {
		for (const t of tools) if (layersOn.has(t.name)) t.url?.arrive();
	});
	onDestroy(() => tools.forEach((t) => t.url?.leave()));
	// Written back over the same history entry, with the keys of what was dropped.
	onMount(() => {
		if (arrival.tidied) setLayers(layersOn);
	});
	// Back, forward and a link to this page keep it mounted: the address is read
	// again. A link that names no layers leaves them as they are.
	afterNavigate((nav) => {
		const named = nav.type === 'link' && nav.to?.url.searchParams.has('layers');
		if (nav.type !== 'popstate' && !named) return;
		const { on, tidied } = readLayers();
		for (const t of tools) {
			if (on.has(t.name)) t.url?.arrive();
			else t.url?.hold(false);
		}
		layersOn = on;
		if (tidied) layerUrl().write(on);
		if (tools.some((t) => t.tab && on.has(t.name))) devicePanelOpen = layersPanelOpen = false;
	});
	function setLayers(next: Set<string>): void {
		layersOn = next;
		layerUrl().write(next);
		for (const t of tools) t.url?.hold(next.has(t.name));
	}
	function toggleLayer(name: string): void {
		setLayers(switchLayer(layersOn, name, rules()));
	}
	let enabledTools = $derived(tools.filter((t) => layersOn.has(t.name)));
	/** The tab tool that is on: its panel is the open one. */
	let tabTool = $derived(enabledTools.find((t) => t.tab));

	// The page's own panel counts as content, so a page that has one starts open.
	// A tab tool on a phone sits in a band over the drive card, not in the full-screen
	// sidebar, so the map stays visible and tappable above it.
	let tabBand = $derived(tabTool !== undefined && isMobileView && !framed);
	let panelOpen = $derived(
		devicePanelOpen ||
			layersPanelOpen ||
			(tabTool !== undefined && !tabBand) ||
			panelContent !== undefined
	);
	// The band keeps the header (56 px), the menu and MAP_MIN_H of map free.
	let bandH = $derived(Math.min(dockH, viewportH - 56 - menuH - MAP_MIN_H));
	let mapInsetBottom = $derived(
		dock ? dockH + menuH : tabBand ? bandH + menuH : framed ? menuH : 0
	);
	// scrollablePanel describes the PAGE's panel. The device and layer panels
	// scroll themselves and dock flush, so the column drops its 12px 16px padding
	// and its own scroll while one of them is up.
	let columnScrolls = $derived(scrollablePanel && !devicePanelOpen && !layersPanelOpen && !tabTool);

	// How far the sidebar layout's bottom slot (phone: the menu, the drive card, the
	// band) reaches up over the map; the device card sits above it. Measured, because
	// the slot's height is its content's. Zero on desktop, where the slot is a side column.
	let cardInset = $state(0);
	$effect(() => {
		void isMobileView;
		void mapInsetBottom;
		const slot = sidebarEl?.querySelector('.bottom-slot');
		const container = sidebarEl?.parentElement?.querySelector('.map-container');
		if (!slot || !container) {
			cardInset = 0;
			return;
		}
		const measure = () =>
			(cardInset = coveredBottom(container.getBoundingClientRect(), slot.getBoundingClientRect()));
		measure();
		const ro = new ResizeObserver(measure);
		ro.observe(slot);
		ro.observe(container);
		return () => ro.disconnect();
	});

	/** Opens the tab of `name` (the others close), or closes it when it is open. */
	function toggleTab(name: string): void {
		const opening = !layersOn.has(name);
		let next = new Set(layersOn);
		for (const t of tools) if (t.tab) next.delete(t.name);
		if (opening) {
			next = switchLayer(next, name, rules());
			devicePanelOpen = false;
			layersPanelOpen = false;
		}
		setLayers(next);
	}
	/** Another panel opens: the tab tools go off. */
	function closeTabs(): void {
		if (!tabTool) return;
		const next = new Set(layersOn);
		for (const t of tools) if (t.tab) next.delete(t.name);
		setLayers(next);
	}
	// The enabled tools' deck layers; unpickable while a mode holds the click.
	let toolLayers = $derived(
		enabledTools
			.flatMap((t) => t.layerConfigs ?? [])
			.map((c) => ($mapClickHeld ? { ...c, pickable: false } : c))
	);
	/** The alarms of the drive whose track is drawn, those with a place. */
	let driveAlarmMarks = $state.raw<ReturnType<typeof placed>>([]);
	let pick = $derived(
		(driveAlarmMarks.length > 0 && !$mapClickHeld) ||
			(picking ?? ($pointRouteMode || toolLayers.some((c) => c.pickable !== false)))
	);

	// The enabled tools' colour scales on the map (mapLegend.ts), in the panel's order.
	const legendHandles = new Map<string, LegendHandle>();
	$effect(() => {
		const want = new Map(
			enabledTools.flatMap((t, i) =>
				t.legend
					? [[t.name, { ...t.legend, id: t.name, title: t.label, icon: t.icon, order: i }] as const]
					: []
			)
		);
		untrack(() => {
			for (const [id, h] of legendHandles)
				if (!want.has(id)) {
					h.remove();
					legendHandles.delete(id);
				}
			for (const [id, spec] of want) {
				const h = legendHandles.get(id);
				if (h) h.update(spec);
				else legendHandles.set(id, addLegend(spec));
			}
		});
	});
	onDestroy(() => {
		for (const h of legendHandles.values()) h.remove();
		legendHandles.clear();
	});

	// The map's one darkening: the darkest request of the enabled tools.
	let darkLevel = $derived(Math.max(0, ...enabledTools.map((t) => t.dim ?? 0)));
	let darkening = $state<Darkening | null>(null);
	$effect(() => darkening?.ground($mapDark));
	// Under a tool that draws light, the map itself is dark, whatever the preference.
	const holdGround = groundHold();
	$effect(() => {
		const on = enabledTools;
		untrack(() => holdGround(on));
	});
	onDestroy(() => holdGround([]));
	$effect(() => darkening?.set(darkLevel));

	// Each enabled tool mounted once the map is up, keyed by name. Switched off,
	// it lets go of the click and of the darkening at once, fades its layers out,
	// then its cleanup runs; the map going runs every cleanup at once (unmountTools).
	type Up = { m: MapLike; container: HTMLDivElement; darkening: Darkening };
	type Mounted = {
		scope: LayerScope<MapLike>;
		cleanup: (() => void) | void;
		leaving: boolean;
	};
	let mapUp = $state<Up | null>(null);
	const mountedTools = new Map<string, Mounted>();
	function unmountTools(): void {
		for (const t of mountedTools.values()) {
			t.scope.cancel();
			t.cleanup?.();
		}
		mountedTools.clear();
	}
	function mountTool(t: MapTool, up: Up): void {
		const mt: Mounted = { scope: layerScope(up.m), cleanup: undefined, leaving: false };
		mountedTools.set(t.name, mt);
		mt.cleanup = t.onmapready?.(mt.scope.map, up.container, up.darkening);
	}
	function leaveTool(t: MapTool | undefined, name: string, mt: Mounted): void {
		mt.leaving = true;
		if (t?.mode && get(activeMapMode) === t.mode) setMapMode(null);
		mt.scope.out(() => {
			mountedTools.delete(name);
			mt.cleanup?.();
		});
	}
	function returnTool(t: MapTool, mt: Mounted): void {
		mt.leaving = false;
		mt.scope.back();
		if (t.mode) setMapMode(t.mode);
	}
	$effect(() => {
		const up = mapUp;
		const on = enabledTools;
		untrack(() => {
			if (!up) return;
			const names = new Set(on.map((t) => t.name));
			for (const [name, mt] of mountedTools)
				if (!names.has(name) && !mt.leaving)
					leaveTool(
						tools.find((t) => t.name === name),
						name,
						mt
					);
			for (const t of on) {
				const mt = mountedTools.get(t.name);
				if (!mt) mountTool(t, up);
				else if (mt.leaving) returnTool(t, mt);
			}
		});
	});

	// A tool with a `mode` is on only while its mode is. Mounting turns the mode on
	// (the others go off); another mode taking the click switches the tool off.
	$effect(() => {
		const active = $activeMapMode;
		untrack(() => {
			for (const t of enabledTools)
				if (t.mode && t.mode !== active && mountedTools.get(t.name)?.leaving === false)
					toggleLayer(t.name);
		});
	});

	// Deck's filter keeps the trail's points up to the followed vehicle (trailSeconds).
	const TRAIL_WHOLE = 1e9;
	const TRAIL_FILTER = [new DataFilterExtension({ filterSize: 1 })];

	// ── Shared layer groups ──────────────────────────────────────────────────────
	const baseUrl = browser ? `${window.location.protocol}//${window.location.host}` : '';
	let pointsLoading = $state(false);
	const setPointsLoading = (on: boolean) => (pointsLoading = on);
	let trackUrl = $derived(
		trackPointsUrl(
			baseUrl,
			trackDevices ?? $selectedDevices,
			t_start,
			t_end,
			DENSITY_FACTOR,
			$tileRevision
		)
	);
	let g = $derived({
		tracks: layers.tracks ?? (layersOn.has(TRACKS) ? 'always' : 'off'),
		pointRoute: layers.pointRoute ?? true,
		plannedRoute: layers.plannedRoute ?? true,
		prediction: layers.prediction ?? true,
		live: layers.live ?? true
	});
	let tracksVisible = $derived(
		g.tracks === 'always' || (g.tracks === 'auto' && ($pointRouteMode || $followDevice !== null))
	);

	let trackKeys = $derived(
		trackDevices ? new Set(trackDevices.map(deviceRefKey)) : $selectedDeviceKeys
	);
	let drawnPointRoute = $derived(pointRouteLine ?? $pointRoutePath);
	// Apart from the layer lists, which live fixes rebuild: the trip's chevrons and its line
	// are built again only when the trip is.
	let pointRouteSegments = $derived(
		drawnPointRoute.length > 1 ? buildTrackSegments(drawnPointRoute) : []
	);
	const forecastSegments = (hops: PathHop[]) =>
		hops.map((h, idx) => ({ idx, path: h.path, speed: h.speed_kmh, share: h.share }));
	// The followed vehicle as the follow draws it, behind its newest fix.
	let followedAt = $derived(
		$followPoint && $followPoint.key === $followDevice ? $followPoint : null
	);
	// The live trail's points of that device end there. A number, so that the layers
	// change as a fix is passed, not with every frame.
	let trailEnd = $derived(followedAt ? trailSeconds(followedAt.passedTs) : TRAIL_WHOLE);

	// What is held reaches further than the line is drawn.
	let drawnWay = $derived(mapLine($futurePathData, $futurePathForecast?.branches ?? []));
	// The prediction is held while the car stays on it (future_path.js); it is
	// joined at the followed car's newest fix, not behind it, and led in from where
	// the car is drawn.
	let anchoredPrediction = $derived.by(() => {
		const segments = forecastSegments(drawnWay.hops);
		const p = $followDevice === null ? undefined : $LiveData.positions?.[$followDevice];
		if (!p || !Number.isFinite(p.longitude) || !Number.isFinite(p.latitude)) return segments;
		return anchorPrediction(segments, [p.longitude, p.latitude]);
	});
	let drawnPrediction = $derived(
		anchoredPrediction.length ? leadIn(anchoredPrediction, followedAt) : anchoredPrediction
	);
	// A list of its own: it changes with every follow frame, the others must not.
	let forecastLayers = $derived(
		g.prediction
			? predictionLayers('future-path', drawnPrediction, {
					guess: $futurePathForecast?.source === 'statistics',
					branches: drawnWay.branches.map(forecastSegments)
				})
			: []
	);
	const trailProps = (followed: string | null, end: number) => ({
		getFilterValue: (d: ScatterEntry) =>
			d.key === followed && d.t !== undefined ? d.t : -TRAIL_WHOLE,
		filterRange: [-2 * TRAIL_WHOLE, end]
	});
	// 'off' builds no layer: deck's TileLayer fetches the viewport's tiles in
	// updateState whether or not it is visible, so a hidden cloud still loaded.
	let lowerLayers = $derived([
		...(g.tracks === 'off'
			? []
			: [
					buildTrackPointsConfig({
						url: trackUrl,
						keys: trackKeys,
						visible: tracksVisible,
						color: trackColor,
						together: layersOn.has('fog'),
						onLoading: setPointsLoading,
						under3d: toolLayers.some((c) => c.props?.extruded)
					})
				]),
		...toolLayers,
		...(g.plannedRoute ? $routeLayerData.map((c) => ({ ...c, type: 'PathLayer' })) : [])
	]);
	let upperLayers = $derived([
		...(g.pointRoute && drawnPointRoute.length > 1
			? [
					...trackLineLayers({
						idPrefix: 'point-route',
						casingPath: drawnPointRoute.map((pt) => [pt.lng, pt.lat]),
						segments: pointRouteSegments
					}),
					chevronConfig('point-route-chevrons', {
						data: pointRouteSegments,
						positions: drawnPointRoute,
						// A page's refined copy (pointRouteLine) keeps the loaded trip's chevrons.
						base: $pointRoutePath
					})
				]
			: []),
		...(g.pointRoute && drawnPointRoute.length > 1 && driveAlarmMarks.length
			? [
					{
						...alarmLayer(driveAlarmMarks, { tap: tapAlarm, hover: hoverAlarm }),
						pickable: !$mapClickHeld
					}
				]
			: []),
		...layerConfigs,
		// Last: deck draws in array order, and the live trail goes over every other layer.
		...(g.live
			? [
					{
						id: 'live-track-scatterplot-layer',
						type: 'ScatterplotLayer',
						pickable: false,
						extensions: TRAIL_FILTER,
						updateTriggers: { getFilterValue: [$followDevice] },
						props: {
							...trailProps($followDevice, trailEnd),
							data: $scatterplot_data,
							getPosition: (d: ScatterEntry) => d.position,
							getRadius: (d: ScatterEntry) => d.size ?? 1,
							getFillColor: (d: ScatterEntry) => d.color ?? [255, 0, 0, 255],
							radiusMinPixels: 2
						}
					},
					{
						id: 'live-track-pending-scatterplot-layer',
						type: 'ScatterplotLayer',
						pickable: false,
						extensions: TRAIL_FILTER,
						updateTriggers: { getFilterValue: [$followDevice] },
						props: {
							...trailProps($followDevice, trailEnd),
							data: $pendingTrail_data,
							getPosition: (d: ScatterEntry) => d.position,
							getRadius: (d: ScatterEntry) => d.size ?? 1,
							getFillColor: (d: ScatterEntry) => d.color ?? [255, 0, 0, 255],
							radiusMinPixels: 2
						}
					}
				]
			: [])
	]);
	// Flow particles out from a clicked point while its trip loads (clickPulse.ts):
	// white over a black casing, so it reads on the light basemap and on a track.
	let pulseLayer = $derived.by(() => {
		const p = $pulse;
		if (!p) return [];
		if (!p.trips.length) {
			const r = ringAt(p.time);
			return [
				markerLayer('point-route-clicked', p.at, 'point'),
				{
					id: 'point-route-pulse-ring',
					type: 'ScatterplotLayer',
					pickable: false,
					data: [p.at],
					getPosition: (d: [number, number]) => d,
					filled: false,
					stroked: true,
					getLineColor: [255, 255, 255, Math.round(255 * r.alpha)],
					lineWidthMinPixels: 3,
					radiusMinPixels: r.px,
					radiusMaxPixels: r.px,
					updateTriggers: { getLineColor: [r.alpha] }
				}
			];
		}
		const trips = (id: string, color: number[], width: number) => ({
			id,
			type: 'TripsLayer',
			pickable: false,
			data: p.trips,
			getPath: (d: PulseTrip) => d.path,
			getTimestamps: (d: PulseTrip) => d.timestamps,
			getColor: color,
			currentTime: p.time,
			trailLength: TRAIL_MS,
			fadeTrail: true,
			widthMinPixels: width,
			capRounded: true,
			jointRounded: true
		});
		return [
			trips('point-route-pulse-casing', [0, 0, 0], 8),
			trips('point-route-pulse', [255, 255, 255], 4),
			markerLayer('point-route-clicked', p.at, 'point')
		];
	});
	// The part of the trip the particles have passed, from the tiles, until the track
	// replaces it: trackLine's casing and core, revealed by time (data fixed per click).
	let pulseLineLayers = $derived.by(() => {
		const p = $pulse;
		if (!p || !p.core.length) return [];
		const reveal = {
			type: 'TripsLayer',
			pickable: false,
			currentTime: p.reveal,
			trailLength: RUN_MS,
			fadeTrail: false,
			capRounded: true,
			jointRounded: true,
			widthUnits: 'pixels'
		};
		return [
			{
				...reveal,
				id: 'point-route-pending-casing',
				casing: true,
				data: p.trips,
				getPath: (d: PulseTrip) => d.path,
				getTimestamps: (d: PulseTrip) => d.timestamps,
				getColor: CASING_COLOR,
				getWidth: CASING_WIDTH
			},
			{
				...reveal,
				id: 'point-route-pending-core',
				data: p.core,
				getPath: (d: PulseSegment) => d.path,
				getTimestamps: (d: PulseSegment) => d.timestamps,
				getColor: (d: PulseSegment) => speedColorKmh(d.speed),
				getWidth: CORE_WIDTH
			}
		];
	});
	let deckLayers = $derived([
		...lowerLayers,
		...forecastLayers,
		...upperLayers,
		...pulseLineLayers,
		...pulseLayer
	]);
	$effect(() => {
		if (!$pointRouteLoading) stopPulse();
	});
	$effect(() => stopPulse);

	// The trip's own loading state, on the map's loading indicator (MapLoadingChip)
	// for as long as this surface is up: a trip left in flight by leaving the page
	// is aborted, and its store keeps the flag up, so letting go here is what stops
	// it loading the next surface's indicator.
	$effect(() => {
		setLayerLoading('Trip', $pointRouteLoading);
		return () => setLayerLoading('Trip', false);
	});
	// The points and the fog come from the same tiles: one name for both, the fog's own when it is alone.
	let pointsOn = $derived(g.tracks !== 'off' && tracksVisible);
	$effect(() => setLayerLoading('Tracks', pointsOn && (pointsLoading || fogLoading)));
	$effect(() => setLayerLoading('Fog of war', !pointsOn && fogLoading));
	onDestroy(() => {
		setLayerLoading('Tracks', false);
		setLayerLoading('Fog of war', false);
	});

	// ── Live follow session ──────────────────────────────────────────────────────
	// The camera that flies to a followed device is the ViewportManager's, fed from
	// the Traccar relay. Both belong to the `live` group: a page that asks for the
	// live layers is asking to follow a device, and without the feed there are no
	// fixes to push, which is why clicking a device did nothing off /map.
	let viewportManager: ViewportManager | null = null;
	let deviceCard = $state<HTMLDivElement | null>(null);

	function pushFix(p: TraccarPosition | undefined): void {
		if (!p) return;
		viewportManager?.pushFix(
			// typeof NaN === 'number', so isFinite has to be explicit: a bad fix would
			// interpolate to a NaN centre and crash MapLibre ("failed to invert matrix").
			(p.fixes ?? [p]).flatMap((f) => {
				const ts = Date.parse(f.fixTime ?? '');
				if (!Number.isFinite(ts)) return [];
				return {
					ts,
					lat: f.latitude,
					lng: f.longitude,
					course: typeof f.course === 'number' && Number.isFinite(f.course) ? f.course : undefined,
					// Traccar reports knots; the VM buffer is km/h.
					speed:
						typeof f.speed === 'number' && Number.isFinite(f.speed) ? f.speed * KNOTS_TO_KMH : 0
				};
			})
		);
	}

	// A device list that grows (a late device's refresh) draws its icon without
	// waiting for the next frame: processData reads deviceData non-reactively.
	$effect(() => {
		void $deviceData;
		if (browser && g.live) processData();
	});

	$effect(() => {
		if (!browser || !g.live || !$LiveData) return;
		processData();
		const id = $followDevice;
		if (id === null) return;
		const p = $LiveData.positions?.[id];
		if (p?.longitude != null && p?.latitude != null) {
			updateFuturePath(
				{
					longitude: p.longitude,
					latitude: p.latitude,
					course: p.course,
					speed: p.speed,
					ignition: typeof p.attributes?.ignition === 'boolean' ? p.attributes.ignition : undefined
				},
				id
			);
		}
		pushFix(p);
	});

	function handleMapReady(m: MapLike, container: HTMLDivElement): () => void {
		if (g.live) viewportManager = new ViewportManager(m, initialViewState);
		// Desktop: the open sidebar column floats over the left of the map.
		if (viewportManager) {
			viewportManager.coveredLeft = (canvasLeft) =>
				sidebarCover(sidebarEl, panelOpen && !isMobileView, canvasLeft);
			// A phone's bottom slot (menu, drive card, band) lies over the map, and so does the
			// card above it. Beside a live vehicle's gauges a desktop's card stands at the side:
			// the camera takes no notice of it there.
			const overBottom = (canvas: DOMRect) =>
				!isMobileView && container.querySelector(':scope > .gauges.live')
					? 0
					: cardCover(
							{
								left: canvas.left + (viewportManager?.coveredLeft(canvas.left) ?? 0),
								top: canvas.top,
								right: canvas.right,
								bottom: canvas.bottom
							},
							deviceCard?.getBoundingClientRect()
						);
			viewportManager.coveredBottom = (canvas) => Math.max(cardInset, overBottom(canvas));
			// Read per frame: the strip is the map page's overlay, rendered inside the container,
			// and a phone's top bar lies over the map too.
			viewportManager.coveredTop = (canvas) =>
				Math.max(
					...[container.querySelector('.strip'), sidebarEl?.querySelector('.sidebar-header')].map(
						(el) => cardCoverTop(canvas, el?.getBoundingClientRect())
					)
				);
			viewportManager.lookAhead(true);
		}
		viewport = viewportManager;
		// The address search joins the navigation control in the top-right group. A
		// picked place is framed through the camera authority above, by its settled
		// fit: the framing is dropped when the camera has been taken in the meantime
		// (a gesture, a follow) rather than fought for.
		const search = new AddressSearchControl(({ bounds, fit }) =>
			viewportManager?.fitBoundsSettled(bounds, fit)
		);
		m.addControl(search, 'top-right');
		// Without the live group there is no ViewportManager to keep the camera:
		// each settled move goes to viewStateStore and the URL here instead.
		const keepCamera = () => {
			const c = m.getCenter();
			const v = {
				...get(viewStateStore),
				longitude: c.lng,
				latitude: c.lat,
				zoom: m.getZoom(),
				pitch: m.getPitch(),
				bearing: m.getBearing()
			};
			viewStateStore.set(v);
			updateURL(v);
		};
		if (!g.live) m.on('moveend', keepCamera);
		const pageCleanup = onmapready?.(m, container);
		const dark = mountDarkening(m);
		darkening = dark;
		mapUp = { m, container, darkening: dark };
		return () => {
			m.off('moveend', keepCamera);
			// Now, not in the effect: the map is removed right after this returns.
			m.removeControl(search);
			unmountTools();
			mapUp = null;
			darkening = null;
			dark.destroy();
			pageCleanup?.();
			viewportManager?.destroy();
			viewportManager = null;
			viewport = null;
		};
	}

	// ── The drive's alarms (alarmMarks.ts) ───────────────────────────────────
	const alarmPopup = createAlarmPopup();

	function tapAlarm(a: (typeof driveAlarmMarks)[number]): void {
		const trip = $pointRouteStats;
		if (mapUp && trip)
			alarmPopup.open(mapUp.m, alarmsAt(mapUp.m, driveAlarmMarks, a), trip, true, a);
	}

	function hoverAlarm(a: (typeof driveAlarmMarks)[number] | null): void {
		const trip = $pointRouteStats;
		if (!a) alarmPopup.leave();
		else if (mapUp && trip)
			alarmPopup.open(mapUp.m, alarmsAt(mapUp.m, driveAlarmMarks, a), trip, false, a);
	}

	// Derived, so that a layer switched elsewhere asks nothing again.
	let alarmTrip = $derived(g.pointRoute ? $pointRouteStats : null);
	$effect(() => {
		const trip = alarmTrip;
		// The series answers a window of at most 24 h.
		if (!trip || trip.to - trip.from > 24 * 3_600_000) return;
		const ctl = new AbortController();
		fetch(`${tripHref('/api/drives/series', trip)}&only=alarms`, { signal: ctl.signal })
			.then(async (res) => {
				if (!res.ok) return;
				const marks = placed((await res.json()).alarms ?? []);
				if (ctl.signal.aborted) return;
				driveAlarmMarks = marks;
				// A link that names a moment opens its mark, once.
				const at = Number(urlSlice('moment').read(new URL(location.href)).at);
				const hit = at ? marks.find((a) => Math.abs(a.t - at) < 1000) : undefined;
				if (hit && mapUp) {
					urlSlice('moment').write({ at: null });
					tapAlarm(hit);
				}
			})
			// Without the marks the drive is still the drive.
			.catch(() => {});
		return () => {
			ctl.abort();
			driveAlarmMarks = [];
			alarmPopup.close();
		};
	});

	/**
	 * A track point picks the trip it belongs to; anything else is the page's.
	 *
	 * Identified by the feature, not by layer id: MVTLayer reports the pick
	 * against its SUB-layer, whose id carries the tile coordinates.
	 */
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	function onDeckFeatureClick(e: any) {
		if ($pointRouteMode) {
			const target = pointRouteTarget(e?.detail?.feature, trackKeys);
			if (target) {
				// Particles along what the loaded tiles hold of the trip until its track is drawn.
				const { track, c } = tileTrip(
					tilePoints(
						e?.detail?.layer?.state?.tileset?.selectedTiles ?? [],
						target.deviceId,
						target.serverId
					),
					target.ts * 1000,
					TRIP_GAP_S * 1000
				);
				const at = e?.detail?.coordinate;
				if (track.length) startPulse([track[c].lng, track[c].lat], track, c);
				else if (at) startPulse([at[0], at[1]], [], 0);
				void selectPointRoute(target.deviceId, target.serverId, target.ts);
				return;
			}
		}
		onfeatureclick?.(e);
	}

	// Escape does what the card's "Stop following" does.
	onMount(() => {
		if (!g.live) return;
		return escStopsFollow(
			() => get(followDevice) !== null,
			() => followDevice.set(null)
		);
	});

	onMount(() => {
		void loadDeviceDetails(); // the live server's id, for deviceData
		const storedDockH = Number(localStorage.getItem(DOCK_H_KEY));
		if (storedDockH > 0) dockUserH = storedDockH;
		// Only a surface that always draws the cloud wants every device selected.
		// 'auto' starts empty: the list and the tiles are there, nothing is drawn
		// until a device is picked. Read off the prop, not the Tracks row: with the
		// cloud switched off the overlays still draw the selection.
		if ((layers.tracks ?? 'always') === 'always') {
			// A coverage-off device has no data to draw and no checkbox to untick it.
			selectedDevices.seedOnce(
				startSelection(devices, prefs.deviceLooks, urlSlice('trip').read().device),
				devices.some((d) => !d.disabled)
			);
		}
		let stopBackfill = () => {};
		if (g.live) {
			openTRCWebSocket();
			// Not for the follow a page arrives with: the prediction is still its own.
			let predictedFor = get(followDevice);
			followDevice.subscribe((follow) => {
				if (follow !== predictedFor || follow === null) clearFuturePath();
				predictedFor = follow;
			});
			// The fixes the map is otherwise blind to: on load the window newer than
			// the MVT tiles and older than the first WS frame, then whatever the page
			// missed while away. Best-effort, trail only.
			stopBackfill = startLiveBackfill();
		}
		const mq = window.matchMedia('(max-width: 1023px)');
		const update = () => {
			const wasMobile = isMobileView;
			isMobileView = mq.matches;
			if (!isInitialized || (wasMobile !== isMobileView && !isInitialized)) {
				// A page with its own panel opens on that, not on the device list.
				devicePanelOpen = !isMobileView && panelContent === undefined && !tabTool;
				isInitialized = true;
			}
		};
		update();
		mq.addEventListener('change', update);
		return () => {
			mq.removeEventListener('change', update);
			stopBackfill();
		};
	});
</script>

<svelte:window bind:innerHeight={viewportH} />

<MapShell
	{initialViewState}
	onmapready={handleMapReady}
	insetBottom={mapInsetBottom}
	insetTop={framed ? frameTop : 0}
	insetLeft={railW}
	background={mapBackground ?? (darkLevel > 0 ? darkBackdrop(darkLevel, $mapDark) : undefined)}
	buildings3d={buildings3d && enabledTools.every((t) => t.buildings3d !== false)}
>
	{#snippet overlay(m)}
		{#if m}
			<DeckGLOverlay
				map={m}
				layerConfigs={deckLayers}
				picking={pick}
				on:click={(e) => handleMapClick(e.detail.info, e.detail.event)}
				on:featureClick={onDeckFeatureClick}
			/>
			{#if g.plannedRoute}<RouteEndpointMarkers map={m} />{/if}
			{#if g.live}<LiveDeviceMarkers map={m} {viewport} />{/if}
		{/if}
		<!-- Desktop insights: the page's panel docks the route card. -->
		{#if g.plannedRoute && !(framed && insightsPanel && !isMobileView)}<RouteInfoPanel />{/if}
		{#each enabledTools as t (t.name)}{@render t.overlay?.()}{/each}
		<MapLegendStack />
		<!-- The insights layout has no top bar to hold it. -->
		{#if framed && filters && insightsMenuHref}<MapLoadingChip />{/if}
		{#if g.live}<DeviceCard {devices} {prefs} bottomInset={cardInset} bind:card={deviceCard} />{/if}
		{@render overlayExtras?.(m)}
	{/snippet}

	{#if framed && filters && insightsMenuHref}
		<InsightsFrame
			current={insightsMenuHref}
			{filters}
			summary={filterSummary}
			panel={insightsPanel}
			dock={tripCard}
			bind:filtersOpen
			bind:menuOpen={insightsMenuOpen}
			busy={insightsBusy}
			drive={g.pointRoute &&
				(driveArriving ||
					$pointRouteLoading ||
					$pointRouteError !== null ||
					$pointRouteStats !== null)}
			bind:insetTop={frameTop}
			bind:insetLeft={frameLeft}
			bind:insetBottom={frameBottom}
		/>
	{:else}
		<SidebarLayout
			bind:el={sidebarEl}
			{panelOpen}
			scrollablePanel={columnScrolls}
			dock={tripCard}
			band={tabBand ? tabBandSnippet : undefined}
			insetBottom={dock && !isMobileView ? dockH : 0}
			line={isInitialized && !isMobileView ? dateLine : undefined}
		>
			{#snippet header()}
				<TopBar
					devicesOpen={devicePanelOpen}
					routing={$routingMode}
					fuposta={$followDevice !== null && $statsAccess ? $fupostaVisible : null}
					on:toggleFuposta={() => fupostaVisible.update((v) => !v)}
					layersOpen={layersPanelOpen}
					tabs={tools
						.filter((t) => t.tab)
						.map((t) => ({
							name: t.name,
							label: t.label,
							icon: t.icon,
							open: layersOn.has(t.name)
						}))}
					on:toggleTab={(e) => {
						toggleTab(e.detail);
					}}
					on:toggleRouting={() => {
						const entering = !get(routingMode);
						setMapMode(entering ? 'routing' : null);
						if (entering) {
							clearPointRoute();
							devicePanelOpen = false;
							layersPanelOpen = false;
							closeTabs();
						}
					}}
					on:toggleDevices={() => {
						devicePanelOpen = !devicePanelOpen;
						if (devicePanelOpen) {
							layersPanelOpen = false;
							closeTabs();
						}
					}}
					on:toggleLayers={() => {
						layersPanelOpen = !layersPanelOpen;
						if (layersPanelOpen) {
							devicePanelOpen = false;
							closeTabs();
						}
					}}
				>
					<MapLoadingChip inBar />
				</TopBar>
			{/snippet}

			{#snippet panel()}
				<!-- The date range tops every panel this workspace owns, outside their scroll. -->
				{#if devicePanelOpen || layersPanelOpen || tabTool}
					<TrackRange bind:t_start bind:t_end />
				{/if}
				{#if devicePanelOpen}
					<DevicePanel
						{devices}
						{serverNames}
						{prefs}
						{disabledCount}
						showRange={false}
						bind:t_start
						bind:t_end
					/>
				{:else if layersPanelOpen}
					<div class="layers-panel km-scroll pb-14">
						<div class="lp-head" id="lp-one">Show one</div>
						<div role="radiogroup" aria-labelledby="lp-one">
							{@render layerRow(TRACKS, 'Tracks', 'scatter_plot', true)}
							{#each tools.filter((t) => !t.tab && t.rank !== undefined) as t (t.name)}
								{@render toolRow(t)}
							{/each}
						</div>
						{#if tools.some((t) => !t.tab && t.rank === undefined)}
							<div class="lp-head">Add to it</div>
							{#each tools.filter((t) => !t.tab && t.rank === undefined) as t (t.name)}
								{@render toolRow(t)}
							{/each}
						{/if}
					</div>
				{:else if tabTool}
					<div class="tab-panel km-scroll pb-14">{@render tabTool.controls?.()}</div>
				{:else if panelContent}
					{#if panelTitle}<div class="panel-title">{panelTitle}</div>{/if}
					{@render panelContent()}
				{/if}
			{/snippet}

			{#snippet bottom()}
				<BottomMenu anchored />
				{#if insightsMenuHref && insightsMenuOpen}
					<InsightsMenuSheet
						current={insightsMenuHref}
						on:close={() => (insightsMenuOpen = false)}
					/>
				{/if}
			{/snippet}
		</SidebarLayout>
	{/if}

	{#if dock}
		<div
			class="map-dock"
			class:mobile={isMobileView}
			style:height="{dockH}px"
			style:left="{railW}px"
			style:bottom={isMobileView ? `${menuH}px` : undefined}
		>
			<div
				class="dock-resize"
				class:dragging={dockDrag !== null}
				role="separator"
				aria-orientation="horizontal"
				aria-label="Drag to resize the chart and the map"
				title="Drag to resize; double-click to reset"
				onpointerdown={dockGrab}
				onpointermove={dockMove}
				onpointerup={dockDrop}
				onpointercancel={dockDrop}
				ondblclick={dockReset}
			></div>
			{@render dock()}
		</div>
	{/if}
</MapShell>

<!-- A tab tool's panel on a phone: the band's resizable top edge, the date range, the controls. -->
{#snippet tabBandSnippet()}
	<div class="tab-band" style:height="{bandH}px">
		<div
			class="dock-resize"
			class:dragging={dockDrag !== null}
			role="separator"
			aria-orientation="horizontal"
			aria-label="Drag to resize the panel and the map"
			title="Drag to resize; double-click to reset"
			onpointerdown={dockGrab}
			onpointermove={dockMove}
			onpointerup={dockDrop}
			onpointercancel={dockDrop}
			ondblclick={dockReset}
		></div>
		<TrackRange bind:t_start bind:t_end />
		<div class="tab-panel km-scroll pb-2">{@render tabTool?.controls?.()}</div>
	</div>
{/snippet}

<!-- The selected drive's card, in the layouts' dock. -->
{#snippet tripCard()}
	{#if g.pointRoute}<PointRoutePanel {devices} foldable={foldDriveCard} />{/if}
{/snippet}

<!-- Under the bar while the panel is closed, on the computer. -->
{#snippet dateLine()}
	<TrackRange bind:t_start bind:t_end presets={false} />
{/snippet}

{#snippet toolRow(t: MapTool)}
	{@render layerRow(t.name, t.label, t.icon, t.rank !== undefined)}
	{#if t.controls && layersOn.has(t.name)}
		<div class="lp-ctl">{@render t.controls()}</div>
	{/if}
{/snippet}

<!-- A radio does not report a click on itself as a change, and Space on the chosen one
     does nothing: both clear it, so the click and the key are read. -->
{#snippet layerRow(name: string, label: string, icon: string, one: boolean)}
	<label class="lp-row" class:on={layersOn.has(name)} data-layer={name}>
		<input
			type={one ? 'radio' : 'checkbox'}
			name={one ? 'km-layer-one' : undefined}
			class="{one ? 'form-radio' : 'form-checkbox rounded'} h-5 w-5 shrink-0"
			checked={layersOn.has(name)}
			onclick={() => toggleLayer(name)}
			onkeyup={(e) => {
				if (one && e.key === ' ' && layersOn.has(name)) {
					e.preventDefault();
					toggleLayer(name);
				}
			}}
		/>
		<span class="material-icons">{icon}</span>
		<span class="lp-name">{label}</span>
	</label>
{/snippet}

<style>
	/* The band's top edge: an 8 px grab strip with a grip in the middle. */
	.dock-resize {
		position: absolute;
		top: -4px;
		left: 0;
		right: 0;
		height: 8px;
		z-index: 2;
		cursor: ns-resize;
		touch-action: none;
	}
	.dock-resize::after {
		content: '';
		position: absolute;
		left: 50%;
		top: 2px;
		width: 40px;
		height: 4px;
		margin-left: -20px;
		border-radius: 2px;
		background: var(--km-text-faint-3);
	}
	.dock-resize:hover::after,
	.dock-resize.dragging::after {
		background: var(--km-accent);
	}
	/* A finger needs more than the strip: a pad in its middle, mostly over the
	   map, clear of the scale, the attribution and most of the panel's first row. */
	@media (pointer: coarse) {
		.dock-resize::before {
			content: '';
			position: absolute;
			left: 50%;
			top: -26px;
			width: 160px;
			height: 44px;
			margin-left: -80px;
		}
		.dock-resize::after {
			top: 1.5px;
			width: 56px;
			height: 5px;
			margin-left: -28px;
		}
	}
	.map-dock {
		position: absolute;
		left: 0;
		right: 0;
		bottom: 0;
		z-index: 900;
		display: flex;
		flex-direction: column;
		min-height: 0;
		padding: 8px 10px;
		box-sizing: border-box;
		background: var(--km-surface-deep);
		border-top: 1px solid var(--km-divider-soft);
		color: var(--km-text);
	}
	/* The Layers panel: two heads, a row per overlay with its
	   controls under it while it is on. Scrolls itself, as DevicePanel does, and
	   clears the 56px bottom menu the same way (pb-14): the menu is fixed, so the
	   panel runs under it and its end would sit behind it. */
	.layers-panel {
		flex: 1 1 auto;
		min-height: 0;
		overflow-y: auto;
	}
	/* The phone band: above the drive card and the menu in the sidebar's bottom slot, so its end is never under them. */
	.tab-band {
		position: relative;
		display: flex;
		flex-direction: column;
		min-height: 0;
		box-sizing: border-box;
		background: var(--km-surface-sunk);
		border-top: 1px solid var(--km-divider-soft);
	}
	/* A tab tool's panel: scrolls itself and clears the bottom menu, as the Layers panel does. */
	.tab-panel {
		flex: 1 1 auto;
		min-height: 0;
		overflow-y: auto;
		padding: 0 16px;
	}
	.lp-head {
		padding: 6px 12px;
		font-size: 11px;
		font-weight: 600;
		letter-spacing: 0.4px;
		text-transform: uppercase;
		color: var(--km-text-cool-dim);
		background: var(--km-surface-deep);
		border-bottom: 1px solid var(--km-line-faint);
	}
	.lp-row {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 10px 12px;
		border-bottom: 1px solid var(--km-divider-soft);
		cursor: pointer;
		user-select: none;
	}
	.lp-row:hover {
		background: var(--km-tint-05);
	}
	.lp-row .material-icons {
		font-size: 20px;
		color: var(--km-text-muted);
	}
	.lp-name {
		font-size: 14px;
		font-weight: 500;
		color: var(--km-text);
	}
	.lp-row.on .material-icons {
		color: var(--km-accent);
	}
	.lp-row.on .lp-name {
		color: var(--km-text-strong);
	}
	.lp-ctl {
		padding: 8px 14px 12px 44px;
		background: var(--km-surface-deep);
		border-bottom: 1px solid var(--km-divider-soft);
		font-size: 12px;
		color: var(--km-text-2);
	}
	.panel-title {
		font-size: 0.8em;
		text-transform: uppercase;
		letter-spacing: 0.05em;
		color: var(--km-text-faint);
		margin-bottom: 10px;
	}
	:global(.km-alarm-pop .maplibregl-popup-content) {
		padding: 8px 12px;
		background: var(--km-surface-raised);
		color: var(--km-text);
		border-radius: 8px;
		font-size: 13px;
	}
	/* The tip takes the content's ground, on whichever side it points from. */
	:global(.km-alarm-pop .maplibregl-popup-tip) {
		display: none;
	}
	:global(.km-alarm-pop .list) {
		max-height: 30vh;
		max-height: 30dvh;
		overflow-y: auto;
	}
	:global(.km-alarm-pop p) {
		display: flex;
		flex-direction: column;
		margin: 0 18px 6px 0;
	}
	:global(.km-alarm-pop p span) {
		color: var(--km-text-muted);
		font-size: 11px;
	}
	:global(.km-alarm-pop a) {
		color: var(--km-accent);
	}
	:global(.km-alarm-pop .maplibregl-popup-close-button) {
		width: 28px;
		height: 28px;
		color: var(--km-text-muted);
		font-size: 18px;
	}
</style>
