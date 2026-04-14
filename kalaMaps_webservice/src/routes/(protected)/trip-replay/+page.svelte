<!-- Trip Replay page -->
<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import maplibregl from 'maplibre-gl';
	import { browser } from '$app/environment';
	import DeckGLOverlay from '$lib/components/map/DeckGLOverlay.svelte';
	import BottomMenu from '$lib/components/BottomMenu.svelte';
	import { ViewportManager } from '$lib/utils/viewport/ViewportManager';
	import { setViewportManager } from '$lib/utils/live/deviceFollower';
	import { getInitialViewState } from '$lib/utils/viewStateUrl';
	import { viewStateStore } from '$lib/stores/viewState';
	import { turboColor } from '$lib/utils/colormap';
	import DatePanel from '$lib/components/map/DatePanel.svelte';
	import 'maplibre-gl/dist/maplibre-gl.css';

	interface Position {
		ts: number; lat: number; lng: number;
		speed: number; course: number; alt: number;
	}
	interface PageData { user: any; devices: { id: number; name: string }[]; }
	export let data: PageData;

	// ── Panel state ───────────────────────────────────────────────────────────
	let panelOpen = true;

	// ── Device / date selection ───────────────────────────────────────────────
	let selectedDeviceId: number | null = data.devices[0]?.id ?? null;

	const _today = new Date();
	let tStart: Date = new Date(_today.getFullYear(), _today.getMonth(), _today.getDate(), 0, 0, 0);
	let tEnd: Date   = new Date();

	// ── Trip data ─────────────────────────────────────────────────────────────
	let positions: Position[] = [];
	let loading = false;
	let loadError = '';
	let maxSpeed = 1;

	async function loadTrip() {
		if (!selectedDeviceId) return;
		loading = true; loadError = '';
		try {
			const res = await fetch(
				`/api/trip-replay/${selectedDeviceId}?from=${encodeURIComponent(tStart.toISOString())}&to=${encodeURIComponent(tEnd.toISOString())}`,
				{ credentials: 'include' }
			);
			if (!res.ok) { loadError = await res.text(); return; }
			positions = await res.json();
			maxSpeed = Math.max(1, ...positions.map(p => p.speed));
			currentIndex = 0;
			fitMap();
		} catch (e: any) {
			loadError = e.message;
		} finally {
			loading = false;
		}
	}

	function fitMap() {
		if (!map || positions.length < 2) return;
		const lngs = positions.map(p => p.lng);
		const lats = positions.map(p => p.lat);
		map.fitBounds(
			[[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]],
			{ padding: 60, duration: 800 }
		);
	}

	// ── Playback ──────────────────────────────────────────────────────────────
	let currentIndex = 0;
	let playing = false;
	let speedMult = 1; // 1×, 5×, 10×, 60×
	const SPEEDS = [1, 5, 10, 60];
	let playInterval: ReturnType<typeof setInterval> | null = null;
	const TICK_MS = 100;

	// ── Follow / 3D chase-cam ─────────────────────────────────────────────────
	let followMode = false;
	let userInteracting = false;

	function enableFollow() {
		followMode = true;
		userInteracting = false;
		if (currentPos && map) flyToPos(currentPos);
	}

	function flyToPos(pos: Position) {
		if (!map) return;
		const MIN_SPEED_FOR_BEARING = 5; // km/h
		map.easeTo({
			center: [pos.lng, pos.lat],
			bearing: pos.speed >= MIN_SPEED_FOR_BEARING ? pos.course : map.getBearing(),
			pitch: 45,
			zoom: map.getZoom() < 14 ? 15 : map.getZoom(),
			duration: TICK_MS * Math.max(1, Math.round(speedMult / 2)) * 0.9
		});
	}

	function togglePlay() { playing ? stopPlay() : startPlay(); }

	function startPlay() {
		if (positions.length < 2) return;
		playing = true;
		playInterval = setInterval(() => {
			const step = Math.max(1, Math.round(speedMult / 2));
			currentIndex = Math.min(currentIndex + step, positions.length - 1);
			if (followMode && !userInteracting && positions[currentIndex]) {
				flyToPos(positions[currentIndex]);
			}
			if (currentIndex >= positions.length - 1) stopPlay();
		}, TICK_MS);
	}

	function stopPlay() {
		playing = false;
		if (playInterval) { clearInterval(playInterval); playInterval = null; }
	}

	// ── Stats ─────────────────────────────────────────────────────────────────
	$: currentPos = positions[currentIndex] ?? null;
	$: totalDistanceKm = (() => {
		if (positions.length < 2) return 0;
		let d = 0;
		for (let i = 1; i < positions.length; i++) {
			const R = 6371, a = positions[i], b = positions[i - 1];
			const dLat = (a.lat - b.lat) * Math.PI / 180;
			const dLng = (a.lng - b.lng) * Math.PI / 180;
			const s = Math.sin(dLat/2)**2 + Math.cos(b.lat*Math.PI/180)*Math.cos(a.lat*Math.PI/180)*Math.sin(dLng/2)**2;
			d += R * 2 * Math.atan2(Math.sqrt(s), Math.sqrt(1-s));
		}
		return d;
	})();
	$: avgSpeed = positions.length
		? positions.reduce((s, p) => s + p.speed, 0) / positions.length
		: 0;

	// ── Layer config ──────────────────────────────────────────────────────────
	const TRAIL_LEN = 120;

	$: pathSegments = (() => {
		if (positions.length < 2) return [];
		return positions.slice(0, -1).map((p, i) => ({
			path: [[p.lng, p.lat], [positions[i + 1].lng, positions[i + 1].lat]],
			speed: p.speed,
			isPast: i < currentIndex
		}));
	})();

	$: trailStart = Math.max(0, currentIndex - TRAIL_LEN);

	$: deckLayerConfigs = positions.length < 2 ? [] : [
		// Full route — dim
		{
			id: 'full-route',
			type: 'PathLayer',
			visible: true,
			props: {
				data: pathSegments,
				getPath: (d: any) => d.path,
				getColor: (d: any) => {
					const [r, g, b] = turboColor(d.speed / maxSpeed);
					return d.isPast ? [r, g, b, 180] : [r, g, b, 50];
				},
				getWidth: 3,
				widthMinPixels: 2,
				widthMaxPixels: 6,
				capRounded: true,
				jointRounded: true
			},
			updateTriggers: { getColor: [currentIndex, maxSpeed] }
		},
		// Bright trail behind playhead
		{
			id: 'trail',
			type: 'PathLayer',
			visible: true,
			props: {
				data: pathSegments.slice(trailStart, currentIndex),
				getPath: (d: any) => d.path,
				getColor: (d: any) => {
					const [r, g, b] = turboColor(d.speed / maxSpeed);
					return [r, g, b, 255];
				},
				getWidth: 5,
				widthMinPixels: 3,
				widthMaxPixels: 10,
				capRounded: true,
				jointRounded: true
			},
			updateTriggers: { getColor: [currentIndex, maxSpeed], data: [currentIndex] }
		},
		// Current position dot
		...(currentPos ? [{
			id: 'current-pos',
			type: 'ScatterplotLayer',
			visible: true,
			props: {
				data: [currentPos],
				getPosition: (d: any) => [d.lng, d.lat],
				getRadius: 8,
				getFillColor: [255, 255, 255, 255],
				getLineColor: [80, 80, 80, 200],
				stroked: true,
				lineWidthMinPixels: 2,
				radiusMinPixels: 6,
				radiusMaxPixels: 14,
				pickable: false
			},
			updateTriggers: { getPosition: [currentIndex] }
		}] : [])
	];

	// ── Map setup ─────────────────────────────────────────────────────────────
	const defaultView = {
		longitude: data.user.longitude || 0,
		latitude: data.user.latitude || 0,
		zoom: data.user.zoom || 3,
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
			style: 'https://tiles.openfreemap.org/styles/liberty',
			center: [initialViewState.longitude, initialViewState.latitude],
			zoom: initialViewState.zoom,
			pitch: initialViewState.pitch,
			bearing: initialViewState.bearing,
			attributionControl: false
		});

		if (isMobile) {
			map.addControl(new maplibregl.NavigationControl(), 'top-left');
			map.addControl(new maplibregl.ScaleControl({ maxWidth: 100, unit: 'metric' }), 'bottom-left');
			map.addControl(new maplibregl.AttributionControl({ compact: true }), 'top-left');
		} else {
			map.addControl(new maplibregl.NavigationControl(), 'top-right');
			map.addControl(new maplibregl.ScaleControl({ maxWidth: 100, unit: 'metric' }), 'bottom-left');
			map.addControl(new maplibregl.AttributionControl({ compact: false }), 'bottom-right');
		}

		viewportManager = new ViewportManager(map, initialViewState);
		setViewportManager(viewportManager);
		map.on('load', () => setTimeout(() => map?.resize(), 100));

		// Pause follow on user drag; resume after 3 s of inactivity
		let resumeTimer: ReturnType<typeof setTimeout> | null = null;
		map.on('dragstart', () => {
			userInteracting = true;
			if (resumeTimer) { clearTimeout(resumeTimer); resumeTimer = null; }
		});
		map.on('dragend', () => {
			resumeTimer = setTimeout(() => {
				userInteracting = false;
				resumeTimer = null;
			}, 3000);
		});
	});

	onDestroy(() => {
		stopPlay();
		viewportManager?.destroy();
		viewportManager = null;
		map?.remove();
		map = null;
	});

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
			<DeckGLOverlay {map} layerConfigs={deckLayerConfigs} />
		{/if}
	</div>

	<!-- Sidebar — same structure as h3-stats -->
	<div class="sidebar ui-container">
		<div class="sidebar-header">
			<button class="toggle-btn" on:click={() => (panelOpen = !panelOpen)} aria-label="Toggle panel">
				<span class="material-icons">{panelOpen ? 'expand_less' : 'expand_more'}</span>
			</button>
			<span class="sidebar-title">Trip Replay</span>
		</div>

		{#if panelOpen}
		<div class="panel-container">

			<!-- Device selector -->
			<div class="control-section">
				<label class="section-label" for="device-select">Device</label>
				<select id="device-select" class="select" bind:value={selectedDeviceId}>
					{#each data.devices as d}
						<option value={d.id}>{d.name}</option>
					{/each}
				</select>
			</div>

			<!-- Date range — same picker as map view -->
			<div class="date-panel-wrap">
				<DatePanel bind:t_start={tStart} bind:t_end={tEnd} />
			</div>

			<button class="load-btn" on:click={loadTrip} disabled={loading || !selectedDeviceId}>
				{#if loading}Loading…{:else}Load Trip{/if}
			</button>

			{#if loadError}
				<div class="error">{loadError}</div>
			{/if}

			<!-- Trip stats (shown after load) -->
			{#if positions.length > 0}
				<div class="stats-row">
					<span class="stat"><span class="stat-val">{positions.length.toLocaleString()}</span> pts</span>
					<span class="stat"><span class="stat-val">{totalDistanceKm.toFixed(1)}</span> km</span>
					<span class="stat"><span class="stat-val">{avgSpeed.toFixed(0)}</span> avg km/h</span>
				</div>

				<div class="divider"></div>

				<!-- Current position info -->
				{#if currentPos}
					<div class="pos-info">
						<div class="pos-time">{fmtDate(currentPos.ts)} {fmtTime(currentPos.ts)}</div>
						<div class="pos-speed">{currentPos.speed.toFixed(0)} <span class="unit">km/h</span></div>
					</div>
				{/if}

				<!-- Scrub slider -->
				<div class="control-section">
					<input
						type="range" min="0" max={positions.length - 1}
						bind:value={currentIndex}
						class="slider"
						on:input={stopPlay}
					/>
				</div>

				<!-- Playback controls -->
				<div class="playback-row">
					<button class="play-btn" class:playing on:click={togglePlay}>
						<span class="material-icons">{playing ? 'pause' : 'play_arrow'}</span>
					</button>

					<button class="play-btn" on:click={() => { currentIndex = 0; stopPlay(); }} title="Rewind">
						<span class="material-icons">skip_previous</span>
					</button>

					<button
						class="play-btn" class:active={followMode}
						on:click={() => followMode ? (followMode = false) : enableFollow()}
						title="{followMode ? 'Disable' : 'Enable'} follow / 3D chase cam"
					>
						<span class="material-icons">navigation</span>
					</button>

					<div class="speed-group">
						{#each SPEEDS as s}
							<button
								class="speed-btn" class:active={speedMult === s}
								on:click={() => (speedMult = s)}
							>{s}×</button>
						{/each}
					</div>
				</div>

				<!-- Progress -->
				<div class="progress-text">
					{currentIndex + 1} / {positions.length}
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
		{/if}

		<BottomMenu routing={false} />
	</div>
</div>

<style>
	:global(body) { margin: 0; padding: 0; }
	.page-container { position: absolute; inset: 0; overflow: hidden; }
	.map-container  { position: absolute; inset: 0; }

	/* Sidebar chrome — identical to h3-stats */
	.ui-container {
		z-index: 1000; position: absolute;
		top: 0; left: 0; right: 0; bottom: 0;
		display: flex; flex-direction: column;
		pointer-events: none;
	}
	.ui-container > :global(*) { pointer-events: auto; }

	.sidebar {
		pointer-events: none; width: 100%; height: 100%;
		display: flex; flex-direction: column;
		background: transparent; color: #eee;
	}

	@media (min-width: 1024px) {
		.sidebar {
			width: 400px; position: absolute;
			left: 40px; top: 30px; bottom: 30px;
			height: calc(100vh - 60px);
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
	.sidebar-title { font-weight: 700; font-size: 1em; flex: 1; }

	.toggle-btn {
		background: none; border: none; color: #eee; padding: 8px;
		display: none; align-items: center; justify-content: center;
		cursor: pointer; border-radius: 4px; flex-shrink: 0;
	}
	.toggle-btn .material-icons { font-size: 24px; }
	@media (max-width: 1023px) { .toggle-btn { display: flex; } }

	.panel-container {
		background-color: #1e1e1e; flex: 1; overflow-y: auto;
		padding: 14px 16px; pointer-events: auto;
	}

	/* Controls */
	.control-section { margin-bottom: 10px; }
	.section-label { display: block; font-size: 0.8em; color: #aaa; margin-bottom: 4px; }
	.section-label.mt { margin-top: 8px; }

	.select {
		width: 100%; background: #2a2a2a; color: #eee;
		border: 1px solid #444; border-radius: 4px;
		padding: 6px 8px; font-size: 12px; box-sizing: border-box;
	}
	.select:focus { outline: none; border-color: #666; }

	/* Override DatePanel's absolute/floating positioning for inline sidebar use */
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
		font-size: 11px; color: #aaa;
	}
	.stat { flex: 1; background: #2a2a2a; border-radius: 4px; padding: 6px; text-align: center; }
	.stat-val { display: block; font-size: 14px; font-weight: 700; color: #eee; }

	.divider { height: 1px; background: #333; margin: 10px 0; }

	.pos-info {
		display: flex; justify-content: space-between; align-items: baseline;
		margin-bottom: 8px;
	}
	.pos-time { font-size: 11px; color: #aaa; }
	.pos-speed { font-size: 20px; font-weight: 700; color: #eee; }
	.unit { font-size: 11px; font-weight: 400; color: #888; }

	.slider { width: 100%; accent-color: #4a90e2; }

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

	.speed-group { display: flex; gap: 3px; margin-left: auto; }
	.speed-btn {
		background: #2a2a2a; border: 1px solid #444; border-radius: 3px;
		color: #aaa; cursor: pointer; font-size: 11px; padding: 3px 6px;
	}
	.speed-btn.active { background: #4a90e2; border-color: #4a90e2; color: #fff; }

	.progress-text { font-size: 10px; color: #555; text-align: right; margin-bottom: 8px; }

	.legend-bar { height: 8px; border-radius: 3px; width: 100%; }
	.legend-labels {
		display: flex; justify-content: space-between;
		font-size: 10px; color: #888; margin-top: 2px;
	}

	:global(.maplibregl-canvas) { outline: none; }
</style>
