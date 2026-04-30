<!-- Trip Replay page -->
<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import maplibregl from 'maplibre-gl';
	import { browser } from '$app/environment';
	import DeckGLOverlay from '$lib/components/map/DeckGLOverlay.svelte';
	import DevicePanel from '$lib/components/map/DevicePanel.svelte';
	import BottomMenu from '$lib/components/BottomMenu.svelte';
	import { ViewportManager } from '$lib/utils/viewport/ViewportManager';
	import { setViewportManager } from '$lib/utils/live/deviceFollower';
	import { getInitialViewState } from '$lib/utils/viewStateUrl';
	import { viewStateStore } from '$lib/stores/viewState';
	import { selectedDeviceIDs } from '$lib/stores/devices';
	import { followDevice } from '$lib/stores/shared';
	import { turboColor } from '$lib/utils/colormap';
	import DatePanel from '$lib/components/map/DatePanel.svelte';
	import VehicleGauges from '$lib/components/map/VehicleGauges.svelte';
	import FuturePositionStats from '$lib/components/map/FuturePositionStats.svelte';
	import TripReplayWorker from '$lib/workers/tripReplayWorker?worker';
	import 'maplibre-gl/dist/maplibre-gl.css';

	interface LayerConfig { minZoom: number; maxZoom: number; layerName: string; }
	interface PageData { user: any; devices: { id: number; name: string }[]; layerConfig: LayerConfig[]; }
	export let data: PageData;

	// ── Panel state ───────────────────────────────────────────────────────────
	let panelOpen  = true;
	let fupostaOpen = false;
	let fupostaPos: { lat: number; lon: number; course: number; speed: number } | null = null;
	let fupostaInterval: ReturnType<typeof setInterval> | null = null;

	$: {
		if (fupostaOpen && currentPos) {
			if (!fupostaInterval) {
				fupostaInterval = setInterval(() => {
					if (currentPos) fupostaPos = { lat: currentPos.lat, lon: currentPos.lng, course: currentPos.bearing, speed: currentPos.speed };
				}, 3000);
			}
		} else {
			if (fupostaInterval) { clearInterval(fupostaInterval); fupostaInterval = null; }
			if (!fupostaOpen) fupostaPos = null;
		}
	}

	// ── Date range ────────────────────────────────────────────────────────────
	const _today = new Date();
	let tStart: Date = new Date(_today.getFullYear(), _today.getMonth(), _today.getDate(), 0, 0, 0);
	let tEnd:   Date = new Date();

	// ── Trip state ────────────────────────────────────────────────────────────
	let maxSpeed = 1; // updated from worker SKELETON_READY (actual max across all devices)

	let loading   = false;
	let loadError = '';
	let loaded    = false;           // true after at least one device's skeleton is ready
	let pinned    = false;           // true after tStart/tEnd pinned from 8m table

	// ── Global tile feature store ─────────────────────────────────────────────
	// MVTLayer handles viewport-based tile loading/eviction automatically.
	// onTileLoad / onTileUnload aggregate features across all loaded tiles so a
	// single PathLayer can render without per-tile boundary artifacts.

	const MAX_TRACK_GAP_MS  = 2  * 60 * 60 * 1000; // 2 h — don't connect across data gaps
	const TRAIL_DURATION_MS = 30 * 60 * 1000;        // 30 min trailing highlight

	// Non-reactive: mutated by tile callbacks, triggers rebuild
	const tileFeatureStore = new Map<string, any[]>(); // "z/x/y" → GeoJSON features

	// Reactive: rebuilt whenever tileFeatureStore changes
	let globalTrack: any[] = [];   // sorted, deduped GeoJSON features from all loaded tiles

	function extractFeatures(tileData: any): any[] {
		const raw: any[] = Array.isArray(tileData) ? tileData : (tileData?.features ?? []);
		if (raw.length > 0 && raw[0]?.type === 'FeatureCollection') {
			return raw.flatMap((fc: any) => fc.features ?? []);
		}
		return raw;
	}

	function rebuildGlobalTrack() {
		const seen = new Set<number>();
		const all: any[] = [];
		for (const features of tileFeatureStore.values()) {
			for (const f of features) {
				const ts = f.properties?.timestamp as number;
				if (ts != null && !seen.has(ts)) {
					seen.add(ts);
					all.push(f);
				}
			}
		}
		all.sort((a, b) => (a.properties?.timestamp ?? 0) - (b.properties?.timestamp ?? 0));
		globalTrack = all;
	}

	// Stable callbacks — defined once, not recreated on every reactive tick
	function onMVTTileLoad(tile: any) {
		const { x, y, z } = tile.index;
		tileFeatureStore.set(`${z}/${x}/${y}`, extractFeatures(tile.data));
		rebuildGlobalTrack();
	}

	function onMVTTileUnload(tile: any) {
		const { x, y, z } = tile.index;
		tileFeatureStore.delete(`${z}/${x}/${y}`);
		rebuildGlobalTrack();
	}

	// ── Playback state ────────────────────────────────────────────────────────
	let playheadTs   = 0;            // raw ms timestamp — never snapped
	let tripStartTs  = 0;            // first point of the loaded trip range
	let tripEndTs    = 0;
	let playing      = false;
	let speedMult    = 1;
	let lastTickAt:  number | null = null;
	let rafHandle:   number | null = null;

	// ── Worker seek debounce ─────────────────────────────────────────────────
	let seekTimer: ReturnType<typeof setTimeout> | null = null;
	function seekWorker(ts: number, zoom: number) {
		if (!worker) return;
		if (seekTimer) clearTimeout(seekTimer);
		seekTimer = setTimeout(() => {
			seekTimer = null;
			worker?.postMessage({ type: 'SEEK', ts, zoom });
		}, 80); // 80 ms ≈ 12 fps — reduces detail-loader API call rate
	}

	// Per-device interpolated positions from worker
	let interpPositions = new Map<number, { lat: number; lng: number; speed: number; bearing: number }>();

	// ── Worker ────────────────────────────────────────────────────────────────
	let worker: Worker | null = null;
	let workerGeneration = 0;

	function initWorker() {
		if (worker) { worker.terminate(); worker = null; }
		worker = new TripReplayWorker();
		worker.onmessage = ({ data: msg }) => {
			if (msg.type === 'SKELETON_READY') {
				loaded = true; // tile URL activates — MVT tiles start loading
				if (msg.maxSpeed && msg.maxSpeed > maxSpeed) maxSpeed = msg.maxSpeed;
				// Seek to trip start so worker loads near-zone data for that position
				worker?.postMessage({ type: 'SEEK', ts: tripStartTs, zoom: currentZoom });
			}
			if (msg.type === 'PINNED') {
				pinned = true;
				loading = false; // 8m edge points ready — button unlocks
			}
			if (msg.type === 'POSITIONS') {
				if (msg.generation !== workerGeneration) return;
				const pos = msg.positions as Record<number, { lat: number; lng: number; speed: number; bearing: number }>;
				interpPositions = new Map(Object.entries(pos).map(([k, v]) => [Number(k), v]));
			}
		};
	}

	// ── Load trip ─────────────────────────────────────────────────────────────
	async function loadAll() {
		const deviceIds = $selectedDeviceIDs;
		if (!deviceIds.length) return;

		loading   = true;
		loadError = '';
		loaded    = false;
		pinned    = false;
		interpPositions.clear();

		// Clear tile store — new tileUrl will trigger fresh tile loads via MVTLayer
		tileFeatureStore.clear();
		globalTrack = [];

		tripStartTs = tStart.getTime();
		tripEndTs   = tEnd.getTime();
		playheadTs  = tripEndTs;   // show full trip on load; rewind to replay
		maxSpeed    = 1;           // reset until SKELETON_READY reports actual max
		workerGeneration++;

		// Start worker — skeleton provides playhead interpolation
		initWorker();
		worker?.postMessage({
			type: 'LOAD',
			deviceIds,
			tStart:      tripStartTs,
			tEnd:        tripEndTs,
			zoom:        Math.round(map?.getZoom() ?? 14),
			layerConfig: data.layerConfig
		});
		// loading stays true until PINNED (8m edge points ready)
	}

	// ── Playback ──────────────────────────────────────────────────────────────
	function tick(now: number) {
		if (!playing) return;
		if (lastTickAt !== null) {
			playheadTs += (now - lastTickAt) * speedMult;
			if (playheadTs >= tripEndTs) { playheadTs = tripEndTs; stopPlay(); return; }

			seekWorker(playheadTs, Math.round(map?.getZoom() ?? currentZoom));

			if (followMode && !userInteracting) {
				const pos = interpPositions.get($followDevice ?? -1);
				if (pos) flyToPos(pos);
			}
		}
		lastTickAt = now;
		rafHandle  = requestAnimationFrame(tick);
	}

	function startPlay() {
		if (!loaded || playheadTs >= tripEndTs) return;
		playing    = true;
		lastTickAt = null;
		rafHandle  = requestAnimationFrame(tick);
	}
	function stopPlay() {
		playing = false;
		if (rafHandle) { cancelAnimationFrame(rafHandle); rafHandle = null; }
		lastTickAt = null;
	}
	function togglePlay() { playing ? stopPlay() : startPlay(); }

	// ── Follow / 3D chase-cam ─────────────────────────────────────────────────
	let followMode      = false;
	let userInteracting = false;
	let currentZoom     = 14;

	function flyToPos(pos: { lat: number; lng: number; speed: number; bearing: number }, zoom?: number) {
		if (!map) return;
		map.easeTo({
			center:  [pos.lng, pos.lat],
			bearing: pos.speed >= 5 ? pos.bearing : map.getBearing(),
			pitch:   45,
			...(zoom !== undefined ? { zoom } : {}),
			duration: 80
		});
	}

	// ── Reactive derived state ────────────────────────────────────────────────
	$: currentPos = interpPositions.get($followDevice ?? ($selectedDeviceIDs[0] ?? -1)) ?? null;
	$: gaugeSpeed = currentPos ? Math.round(currentPos.speed) : null;

	// ── Track segments — per-device, gap-filtered, built from globalTrack ───
	// globalTrack is rebuilt by onMVTTileLoad/onMVTTileUnload as MVTLayer
	// loads/evicts tiles based on the current viewport.
	$: trackSegments = (() => {
		if (globalTrack.length < 2) return [] as Array<{ path: number[][]; speed: number; ts: number }>;
		const byDevice = new Map<number, any[]>();
		for (const f of globalTrack) {
			const did = f.properties?.deviceid as number;
			if (!byDevice.has(did)) byDevice.set(did, []);
			byDevice.get(did)!.push(f);
		}
		const segs: Array<{ path: number[][]; speed: number; ts: number }> = [];
		for (const pts of byDevice.values()) {
			for (let i = 0; i < pts.length - 1; i++) {
				const tsA = pts[i].properties?.timestamp as number;
				const tsB = pts[i + 1].properties?.timestamp as number;
				if (tsB - tsA > MAX_TRACK_GAP_MS) continue;
				segs.push({
					path:  [pts[i].geometry.coordinates, pts[i + 1].geometry.coordinates],
					speed: (pts[i].properties?.speed ?? 0) as number,
					ts:    tsA
				});
			}
		}
		return segs;
	})();

	// ── Reactive MVT tile URL — full trip range, all selected devices ─────────
	$: tileUrl = loaded && $selectedDeviceIDs.length
		? `/api/v1/mvt/{z}/{x}/{y}.mvt` +
		  `?device_ids=${$selectedDeviceIDs.join(',')}` +
		  `&t_start=${new Date(tripStartTs).toISOString()}` +
		  `&t_end=${new Date(tripEndTs).toISOString()}`
		: null;

	$: tileLayerConfig = [
		// Tile manager: MVTLayer with no visual output — deck.gl handles spatial tile
		// loading/eviction based on the viewport; onTileLoad/onTileUnload maintain
		// the globalTrack feature store which feeds the PathLayer below.
		...(tileUrl ? [{
			id:      'trip-tile-mgr',
			type:    'MVTLayer',
			visible: true,
			pickable: false,
			props: {
				data:         tileUrl,
				binary:       false,  // need GeoJSON feature objects in onTileLoad
				minZoom:      0,
				maxCacheSize: 200,
				onTileLoad:   onMVTTileLoad,
				onTileUnload: onMVTTileUnload,
				renderSubLayers: () => null  // suppress per-tile drawing
			},
			updateTriggers: {}
		}] : []),
		// Route renderer: single PathLayer built from all loaded tile features.
		// No tile boundaries — no spurious diagonal segments.
		...(trackSegments.length > 0 ? [{
			id:      'trip-route',
			type:    'PathLayer',
			visible: true,
			props: {
				data:    trackSegments,
				getPath: (d: any) => d.path,
				getColor: (d: any) => {
					const [r, g, b] = turboColor(d.speed / maxSpeed);
					if (d.ts > playheadTs)                      return [r, g, b, 35];  // future
					if (d.ts > playheadTs - TRAIL_DURATION_MS)  return [r, g, b, 255]; // trail
					return [r, g, b, 150];                                               // past
				},
				getWidth: (d: any) =>
					(d.ts <= playheadTs && d.ts > playheadTs - TRAIL_DURATION_MS) ? 5 : 3,
				widthMinPixels: 2,
				widthMaxPixels: 8,
				capRounded:   true,
				jointRounded: true,
				pickable:     true
			},
			updateTriggers: { getColor: [playheadTs, maxSpeed], getWidth: [playheadTs] }
		}] : [])
	];

	// ── Current-position dots ─────────────────────────────────────────────────
	$: dotLayerConfigs = interpPositions.size ? [{
		id:   'current-pos',
		type: 'ScatterplotLayer',
		visible: true,
		props: {
			data:            Array.from(interpPositions.entries()).map(([id, pos]) => ({ id, ...pos })),
			getPosition:     (d: any) => [d.lng, d.lat],
			getRadius:       8,
			getFillColor:    [255, 255, 255, 255],
			getLineColor:    [80, 80, 80, 200],
			stroked:         true,
			lineWidthMinPixels: 2,
			radiusMinPixels: 6,
			radiusMaxPixels: 14,
			pickable:        false
		},
		updateTriggers: { getPosition: [interpPositions] }
	}] : [];

	$: deckLayerConfigs = [...tileLayerConfig, ...dotLayerConfigs];

	// ── Map setup ─────────────────────────────────────────────────────────────
	const defaultView = {
		longitude: data.user.longitude || 0,
		latitude:  data.user.latitude  || 0,
		zoom:      data.user.zoom      || 3,
		pitch: 0, bearing: 0
	};
	let initialViewState = browser ? getInitialViewState(defaultView) : defaultView;
	$viewStateStore = initialViewState;

	let mapContainer: HTMLDivElement;
	let map: maplibregl.Map | null = null;
	let viewportManager: ViewportManager | null = null;

	onMount(() => {
		if (!mapContainer) return;
		const isMobile = browser && window.matchMedia('(max-width: 767px)').matches;

		map = new maplibregl.Map({
			container: mapContainer,
			style:     'https://tiles.openfreemap.org/styles/liberty',
			center:    [initialViewState.longitude, initialViewState.latitude],
			zoom:      initialViewState.zoom,
			pitch:     initialViewState.pitch,
			bearing:   initialViewState.bearing,
			attributionControl: false
		});

		if (isMobile) {
			map.addControl(new maplibregl.NavigationControl(), 'top-left');
			map.addControl(new maplibregl.ScaleControl({ maxWidth: 100, unit: 'metric' }), 'bottom-left');
			map.addControl(new maplibregl.AttributionControl({ compact: true }), 'top-right');
		} else {
			map.addControl(new maplibregl.NavigationControl(), 'top-right');
			map.addControl(new maplibregl.ScaleControl({ maxWidth: 100, unit: 'metric' }), 'bottom-left');
			map.addControl(new maplibregl.AttributionControl({ compact: false }), 'bottom-right');
		}

		viewportManager = new ViewportManager(map, initialViewState);
		setViewportManager(viewportManager);
		map.on('load', () => setTimeout(() => map?.resize(), 100));

		// Pause follow on user interaction
		let resumeTimer: ReturnType<typeof setTimeout> | null = null;
		function onInteract() {
			userInteracting = true;
			if (resumeTimer) { clearTimeout(resumeTimer); resumeTimer = null; }
		}
		function onInteractEnd() {
			resumeTimer = setTimeout(() => { userInteracting = false; resumeTimer = null; }, 500);
		}
		map.on('dragstart', onInteract);   map.on('dragend',  onInteractEnd);
		map.on('zoomstart', onInteract);   map.on('zoomend',  onInteractEnd);

		// Notify worker of zoom changes (MVTLayer handles tile switching automatically)
		map.on('zoom', () => {
			if (!map) return;
			const z = Math.round(map.getZoom());
			currentZoom = z;
			worker?.postMessage({ type: 'ZOOM', zoom: z });
		});
	});

	onDestroy(() => {
		stopPlay();
		if (seekTimer) { clearTimeout(seekTimer); seekTimer = null; }
		tileFeatureStore.clear();
		worker?.postMessage({ type: 'UNLOAD' });
		worker?.terminate();
		worker = null;
		if (fupostaInterval) { clearInterval(fupostaInterval); fupostaInterval = null; }
		viewportManager?.destroy();
		map?.remove();
	});

	// ── Map click — set playhead from clicked segment ────────────────────────
	function onPathClick(e: CustomEvent) {
		const { feature, coordinate, layer } = e.detail;
		if (layer?.id === 'trip-route') {
			const ts = feature?.ts as number | undefined;
			if (!ts) return;
			playheadTs = ts; // epoch ms from trackSegments
			if (coordinate) map?.easeTo({ center: coordinate as [number, number], duration: 200 });
			worker?.postMessage({ type: 'SEEK', ts: playheadTs, zoom: currentZoom });
		}
	}

	// ── DevicePanel event handlers ────────────────────────────────────────────
	function onToggleDevice(e: CustomEvent<{ deviceId: number; checked: boolean }>) {
		const { deviceId, checked } = e.detail;
		if (checked) selectedDeviceIDs.update(ids => [...ids, deviceId]);
		else         selectedDeviceIDs.update(ids => ids.filter(id => id !== deviceId));
	}
	function onSetAll()  { selectedDeviceIDs.set(data.devices.map(d => d.id)); }
	function onSetNone() { selectedDeviceIDs.set([]); }

	// ── Formatting helpers ────────────────────────────────────────────────────
	function fmtTime(ts: number) {
		return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
	}
	function fmtDate(ts: number) {
		return new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric' });
	}
</script>

<div class="page-container">
	<div class="map-container" bind:this={mapContainer}>
		{#if map}
			<DeckGLOverlay {map} layerConfigs={deckLayerConfigs} on:featureClick={onPathClick} />
		{/if}
		<VehicleGauges speed={gaugeSpeed} />
		{#if fupostaOpen}
			<FuturePositionStats replayPos={fupostaPos} />
		{/if}
	</div>

	<div class="sidebar ui-container">
		<div class="sidebar-header">
			<button class="panel-btn" class:active={panelOpen} on:click={() => panelOpen = !panelOpen} title="Trip controls">
				<span class="material-icons">play_circle</span>
			</button>
			<span class="sidebar-title">Trip Replay</span>
			<button class="panel-btn" class:active={fupostaOpen} on:click={() => fupostaOpen = !fupostaOpen} title="Speed statistics">
				<span class="material-icons">query_stats</span>
			</button>
		</div>

		{#if panelOpen}
		<div class="panel-container">
		<div class="panel-scroll">

			<!-- Device selector (reuses DevicePanel — checkbox=load, click=follow) -->
			<div class="control-section">
				<label class="section-label">Devices</label>
				<div class="device-panel-wrap">
					<DevicePanel
						devices={data.devices.map(d => ({ id: d.id, name: d.name }))}
						on:toggleDevice={onToggleDevice}
						on:setAll={onSetAll}
						on:setNone={onSetNone}
					/>
				</div>
			</div>

			<!-- Date range -->
			<div class="date-panel-wrap">
				<DatePanel bind:t_start={tStart} bind:t_end={tEnd} />
			</div>

			<button class="load-btn" on:click={loadAll} disabled={loading || !$selectedDeviceIDs.length}>
				{#if loading}Loading…{:else}Load Trip{/if}
			</button>

			{#if loadError}
				<div class="error">{loadError}</div>
			{/if}

			<!-- Playback controls (shown once skeleton is ready) -->
			{#if loaded}
				<div class="stats-row">
					<span class="stat"><span class="stat-val">{$selectedDeviceIDs.length}</span> device{$selectedDeviceIDs.length !== 1 ? 's' : ''}</span>
					{#if !pinned}<span class="stat detail-chip"><span class="stat-val">pinning…</span></span>{/if}
				</div>

				<div class="divider"></div>

				<div class="pos-info">
					<div class="pos-time">{fmtDate(playheadTs)} {fmtTime(playheadTs)}</div>
					{#if currentPos}
						<div class="pos-speed">{currentPos.speed.toFixed(0)} <span class="unit">km/h</span></div>
					{/if}
				</div>

				<!-- Scrub slider — disabled until tStart/tEnd are pinned -->
				<div class="control-section">
					<input
						type="range" min="0" max="1" step="0.0001"
						value={tripEndTs > tripStartTs
							? (playheadTs - tripStartTs) / (tripEndTs - tripStartTs)
							: 0}
						class="slider"
						disabled={!pinned}
						on:input={(e) => {
							stopPlay();
							playheadTs = tripStartTs + +e.currentTarget.value * (tripEndTs - tripStartTs);
							seekWorker(playheadTs, currentZoom);
						}}
					/>
				</div>

				<!-- Playback controls -->
				<div class="playback-row">
					<button class="play-btn" class:playing on:click={togglePlay}>
						<span class="material-icons">{playing ? 'pause' : 'play_arrow'}</span>
					</button>
					<button class="play-btn" on:click={() => { stopPlay(); playheadTs = tripStartTs; worker?.postMessage({ type: 'SEEK', ts: playheadTs, zoom: currentZoom }); }} title="Rewind">
						<span class="material-icons">skip_previous</span>
					</button>
					<button
						class="play-btn" class:active={followMode}
						on:click={() => { followMode = !followMode; if (followMode && currentPos) flyToPos(currentPos, 15); }}
						title="{followMode ? 'Disable' : 'Enable'} follow"
					>
						<span class="material-icons">navigation</span>
					</button>
					<div class="speed-group">
						<span class="speed-label">{speedMult % 1 === 0 ? speedMult.toFixed(0) : speedMult.toFixed(1)}×</span>
						<input type="range" min="0.5" max="60" step="0.5" bind:value={speedMult} class="speed-slider" />
					</div>
				</div>

				<!-- Speed legend -->
				<div class="control-section">
					<div class="legend-bar" style="background: linear-gradient(to right,
						rgb(48,18,59), rgb(49,151,223), rgb(89,231,121),
						rgb(248,197,38), rgb(237,60,15), rgb(122,4,3))">
					</div>
					<div class="legend-labels">
						<span>0</span><span>{maxSpeed.toFixed(0)} km/h</span>
					</div>
				</div>
			{/if}
		</div>
		</div>
		{/if}

		<div style="margin-top: auto;">
			<BottomMenu anchored routing={false} />
		</div>
	</div>
</div>

<style>
	:global(body) { margin: 0; padding: 0; }

	.page-container { position: fixed; inset: 0; overflow: hidden; }
	.map-container  { position: absolute; inset: 0; }

	.ui-container {
		z-index: 1000; position: absolute; inset: 0;
		display: flex; flex-direction: column;
		pointer-events: none;
	}
	.ui-container > :global(*) { pointer-events: auto; }

	.sidebar {
		pointer-events: none; width: 100%;
		height: 100%;
		display: flex; flex-direction: column;
		background: transparent; color: #eee;
	}

	@media (min-width: 1024px) {
		.sidebar {
			width: 400px; position: absolute;
			left: 40px; top: 30px; bottom: 30px;
			height: calc(100% - 60px);
			border-radius: 12px; overflow: hidden;
			pointer-events: auto;
		}
	}

	.sidebar-header {
		background-color: #2a2a2a; border-bottom: 1px solid #374151;
		height: 56px; display: flex; align-items: center;
		padding: 0 16px; flex-shrink: 0; pointer-events: auto;
		gap: 8px;
	}
	.sidebar-title { font-weight: 700; font-size: 1em; flex: 1; text-align: center; }

	.panel-btn {
		background: none; border: none; color: #9e9e9e; padding: 8px;
		display: flex; align-items: center; justify-content: center;
		cursor: pointer; border-radius: 4px; flex-shrink: 0;
		transition: color 0.15s;
	}
	.panel-btn:hover { color: #eee; }
	.panel-btn.active { color: #fff; }
	.panel-btn .material-icons { font-size: 24px; }

	.panel-container {
		background-color: #1e1e1e;
		flex: 1 1 auto;
		display: flex; flex-direction: column;
		overflow: hidden;
		pointer-events: auto;
	}

	.panel-scroll {
		flex: 1; min-height: 0; overflow-y: auto;
		padding: 14px 16px;
		overscroll-behavior: contain;
	}

	.control-section { margin-bottom: 10px; }
	.section-label { display: block; font-size: 0.8em; color: #aaa; margin-bottom: 4px; }

	.device-panel-wrap {
		height: 180px;
		border: 1px solid #333;
		border-radius: 4px;
		overflow: hidden;
	}

	.date-panel-wrap { position: relative; margin-bottom: 10px; }
	.date-panel-wrap :global(.date-panel) {
		position: static !important;
		width: 100% !important;
		box-shadow: none !important;
		border-radius: 4px !important;
	}

	.load-btn {
		width: 100%; padding: 8px; background: #4a90e2; color: #fff;
		border: none; border-radius: 4px; cursor: pointer;
		font-size: 13px; font-weight: 600; margin-bottom: 8px;
		transition: background 0.15s;
	}
	.load-btn:hover:not(:disabled) { background: #5a9fe8; }
	.load-btn:disabled { background: #333; color: #666; cursor: default; }

	.error { color: #ff6b6b; font-size: 11px; margin-bottom: 8px; }

	.stats-row {
		display: flex; gap: 8px; margin-bottom: 10px;
		font-size: 11px; color: #aaa; flex-wrap: wrap;
	}
	.stat { flex: 1; background: #2a2a2a; border-radius: 4px; padding: 6px; text-align: center; min-width: 48px; }
	.stat-val { display: block; font-size: 14px; font-weight: 700; color: #eee; }
	.detail-chip .stat-val { font-size: 11px; color: #4a90e2; }

	.divider { height: 1px; background: #333; margin: 10px 0; }

	.pos-info {
		display: flex; justify-content: space-between; align-items: baseline;
		margin-bottom: 8px;
	}
	.pos-time { font-size: 11px; color: #aaa; }
	.pos-speed { font-size: 20px; font-weight: 700; color: #eee; }
	.unit { font-size: 11px; font-weight: 400; color: #888; }

	.slider { width: 100%; accent-color: #4a90e2; }
	.slider:disabled { opacity: 0.4; cursor: not-allowed; }

	.playback-row {
		display: flex; align-items: center; gap: 6px; margin-bottom: 8px;
	}
	.play-btn {
		background: #2a2a2a; border: 1px solid #444; border-radius: 4px;
		color: #eee; cursor: pointer; padding: 4px 8px;
		display: flex; align-items: center;
		transition: background 0.15s;
	}
	.play-btn .material-icons { font-size: 20px; }
	.play-btn:hover { background: #333; }
	.play-btn.playing, .play-btn.active { background: #4a90e2; border-color: #4a90e2; }

	.speed-group { display: flex; align-items: center; gap: 6px; margin-left: auto; }
	.speed-label { font-size: 11px; color: #eee; min-width: 32px; text-align: right; }
	.speed-slider { width: 90px; accent-color: #4a90e2; cursor: pointer; }

	.legend-bar { height: 8px; border-radius: 3px; width: 100%; }
	.legend-labels {
		display: flex; justify-content: space-between;
		font-size: 10px; color: #888; margin-top: 2px;
	}

	:global(.maplibregl-canvas) { outline: none; }
</style>
