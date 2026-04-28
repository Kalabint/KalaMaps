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
	import VehicleGauges from '$lib/components/map/VehicleGauges.svelte';
	import FuturePositionStats from '$lib/components/map/FuturePositionStats.svelte';
	import 'maplibre-gl/dist/maplibre-gl.css';

	interface Position {
		ts: number; lat: number; lng: number;
		speed: number; course: number; alt: number;
	}
	interface LayerConfig { minZoom: number; maxZoom: number; layerName: string; }
	interface PageData { user: any; devices: { id: number; name: string }[]; layerConfig: LayerConfig[]; }
	export let data: PageData;

	// ── Panel state ───────────────────────────────────────────────────────────
	let panelOpen = true;
	let fupostaOpen = false;

	// Fuposta: request-gated updates. A new request is only sent once the previous
	// one has resolved — so rapid playback never queues up concurrent fetches.
	// If the position changed while a request was in flight, one follow-up fires
	// immediately after the response arrives.
	let fupostaPos: { lat: number; lon: number; course: number; speed: number } | null = null;
	let fupostaInflight = false;
	let fupostaPending: Position | null = null;

	async function fupostaFetch(pos: Position) {
		fupostaInflight = true;
		fupostaPending = null;
		try {
			const res = await fetch(
				`/api/fuposta?lat=${pos.lat}&lon=${pos.lng}&course=${pos.course}`,
				{ credentials: 'include' }
			);
			if (res.ok) fupostaPos = { lat: pos.lat, lon: pos.lng, course: pos.course, speed: pos.speed };
		} catch { /* non-fatal */ } finally {
			fupostaInflight = false;
			// If a newer position arrived while we were in flight, fire for it now.
			if (fupostaPending) fupostaFetch(fupostaPending);
		}
	}

	$: if (fupostaOpen && currentPos) {
		if (!fupostaInflight) {
			fupostaFetch(currentPos);
		} else {
			fupostaPending = currentPos;
		}
	} else if (!fupostaOpen) {
		fupostaPending = null;
		fupostaPos = null;
	}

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
	let detail = '';
	let loadedBracket = -1;

	// ── Bracket detection (derived from server-passed layerConfig) ────────────
	function zoomBracket(zoom: number): number {
		const idx = data.layerConfig.findIndex((l: LayerConfig) => zoom < l.maxZoom);
		return idx === -1 ? data.layerConfig.length : idx;
	}

	// ── Multi-resolution loading ──────────────────────────────────────────────
	// Overview  : full user-selected range at a fixed coarse zoom → gives the big
	//             picture instantly with minimal data transfer.
	// Inner zone: ±INNER_WINDOW_MS around the cursor at the current map zoom →
	//             high-detail chunk that replaces the coarse points in that window.
	// As the cursor plays through the inner zone edge, a new chunk is fetched
	// automatically. Scrubbing far outside the zone also triggers a reload.
	// The two layers are merged into `positions` sorted by timestamp.

	const COARSE_ZOOM     = 4;                          // → kalaMaps_8192m table
	const INNER_WINDOW_MS = 24 * 60 * 60 * 1000;        // ±1 day fine-detail zone
	const INNER_ADVANCE_MS = 6 * 60 * 60 * 1000;        // reload when within 6 h of edge

	let coarsePositions: Position[] = [];
	let innerFromTs = 0;
	let innerToTs   = 0;
	let innerLoading = false;

	function mergePositions(coarse: Position[], fine: Position[], fromTs: number, toTs: number): Position[] {
		const outside = coarse.filter(p => p.ts < fromTs || p.ts > toTs);
		return [...outside, ...fine].sort((a, b) => a.ts - b.ts);
	}

	// ── Fetch ─────────────────────────────────────────────────────────────────
	let overviewController: AbortController | null = null;
	let innerController:    AbortController | null = null;
	let zoomDebounce: ReturnType<typeof setTimeout> | null = null;
	let scrubDebounce: ReturnType<typeof setTimeout> | null = null;

	/** Full-range coarse load. Resets playback to the start. */
	async function loadOverview() {
		if (!selectedDeviceId) return;
		if (overviewController) overviewController.abort();
		overviewController = new AbortController();
		loading = true; loadError = '';
		try {
			const res = await fetch(
				`/api/trip-replay/${selectedDeviceId}?from=${encodeURIComponent(tStart.toISOString())}&to=${encodeURIComponent(tEnd.toISOString())}&zoom=${COARSE_ZOOM}`,
				{ credentials: 'include', signal: overviewController.signal }
			);
			if (!res.ok) { loadError = await res.text(); return; }
			const body = await res.json();

			coarsePositions = body.positions;
			positions        = coarsePositions;
			maxSpeed         = Math.max(1, ...positions.map((p: Position) => p.speed));
			detail           = body.metadata.detail;
			loadedBracket    = zoomBracket(COARSE_ZOOM);

			currentIndex = 0;
			playheadTs   = positions[0]?.ts ?? 0;
			interpPos    = positions[0] ?? null;
			fitMap();
		} catch (e: any) {
			if (e.name === 'AbortError') return;
			loadError = e.message;
		} finally {
			loading = false;
		}
	}

	/** Fine-detail chunk load centred on cursorTs. Merges into coarse base. */
	async function loadInner(cursorTs: number, zoom?: number) {
		if (!selectedDeviceId || coarsePositions.length === 0) return;
		if (innerController) innerController.abort();
		innerController = new AbortController();
		innerLoading = true;

		const z    = zoom ?? Math.round(map?.getZoom() ?? 14);
		const from = new Date(Math.max(tStart.getTime(), cursorTs - INNER_WINDOW_MS));
		const to   = new Date(Math.min(tEnd.getTime(),   cursorTs + INNER_WINDOW_MS));
		innerFromTs = from.getTime();
		innerToTs   = to.getTime();

		try {
			const res = await fetch(
				`/api/trip-replay/${selectedDeviceId}?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}&zoom=${z}`,
				{ credentials: 'include', signal: innerController.signal }
			);
			if (!res.ok) return;
			const body = await res.json();
			const fine: Position[] = body.positions;

			detail    = body.metadata.detail;
			maxSpeed  = Math.max(1, ...coarsePositions.map(p => p.speed), ...fine.map(p => p.speed));
			positions = mergePositions(coarsePositions, fine, innerFromTs, innerToTs);
			snapToTimestamp(playheadTs);
		} catch (e: any) {
			if (e.name === 'AbortError') return;
		} finally {
			innerLoading = false;
		}
	}

	/** Called by the Load Trip button: overview first, then inner chunk. */
	async function loadAll() {
		innerFromTs = 0; innerToTs = 0; coarsePositions = [];
		await loadOverview();
		if (positions.length > 0) loadInner(playheadTs || tStart.getTime());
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

	// ── Playback state ────────────────────────────────────────────────────────
	let currentIndex = 0;
	let playing = false;
	let speedMult = 1;           // 0.5× – 60×
	let playheadTs = 0;          // wall-clock trip timestamp (ms)
	let lastTickAt: number | null = null;
	let rafHandle: number | null = null;
	let interpPos: Position | null = null;

	// ── O(log n) binary search — scrub / zoom reload ──────────────────────────
	function snapToTimestamp(ts: number) {
		if (!positions.length) return;
		let lo = 0, hi = positions.length - 1, result = 0;
		while (lo <= hi) {
			const mid = (lo + hi) >> 1;
			if (positions[mid].ts <= ts) { result = mid; lo = mid + 1; }
			else { hi = mid - 1; }
		}
		// Round to nearest neighbour — not always the earlier point
		if (result + 1 < positions.length) {
			const distCurr = Math.abs(positions[result].ts - ts);
			const distNext = Math.abs(positions[result + 1].ts - ts);
			if (distNext < distCurr) result++;
		}
		currentIndex = result;
		playheadTs = positions[result].ts; // keep slider in sync with snapped point
		interpPos = positions[result];
	}

	// ── Linear interpolation between two recorded points ─────────────────────
	function interpolate(idx: number, ts: number): Position {
		const a = positions[idx];
		const b = positions[idx + 1];
		if (!b || b.ts === a.ts) return a;
		const t = Math.min(1, (ts - a.ts) / (b.ts - a.ts));
		return {
			ts,
			lat: a.lat + (b.lat - a.lat) * t,
			lng: a.lng + (b.lng - a.lng) * t,
			speed: a.speed + (b.speed - a.speed) * t,
			course: a.course,
			alt: a.alt + (b.alt - a.alt) * t
		};
	}

	// ── RAF tick — O(1) forward pointer ───────────────────────────────────────
	function tick(now: number) {
		if (!playing) return;
		if (lastTickAt !== null) {
			playheadTs += (now - lastTickAt) * speedMult;

			while (
				currentIndex < positions.length - 1 &&
				positions[currentIndex + 1].ts <= playheadTs
			) { currentIndex++; }

			interpPos = interpolate(currentIndex, playheadTs);

			if (currentIndex >= positions.length - 1) { stopPlay(); return; }

			// Advance inner chunk when approaching the right edge of the fine zone
			if (!innerLoading && innerToTs < tEnd.getTime() &&
				playheadTs > innerToTs - INNER_ADVANCE_MS) {
				loadInner(playheadTs);
			}

			if (followMode && !userInteracting && interpPos) {
				const snapZoom = !followDidSnap && map && map.getZoom() < 14 ? 15 : undefined;
				if (snapZoom !== undefined) followDidSnap = true;
				flyToPos(interpPos, snapZoom);
			}
		}
		lastTickAt = now;
		rafHandle = requestAnimationFrame(tick);
	}

	function startPlay() {
		if (positions.length < 2) return;
		playing = true;
		playheadTs = positions[currentIndex].ts;
		lastTickAt = null;
		rafHandle = requestAnimationFrame(tick);
	}

	function stopPlay() {
		playing = false;
		if (rafHandle) { cancelAnimationFrame(rafHandle); rafHandle = null; }
		lastTickAt = null;
	}

	function togglePlay() { playing ? stopPlay() : startPlay(); }

	// ── Follow / 3D chase-cam ─────────────────────────────────────────────────
	let followMode = false;
	let userInteracting = false;
	let followDidSnap = false; // true after the first zoom-snap so tick() never re-snaps

	function enableFollow() {
		followMode = true;
		followDidSnap = false; // allow one zoom snap on next frame
		userInteracting = false;
		const pos = interpPos ?? positions[currentIndex];
		if (pos && map) flyToPos(pos);
	}

	function flyToPos(pos: Position, zoom?: number) {
		if (!map) return;
		const MIN_SPEED_KMH = 5;
		map.easeTo({
			center: [pos.lng, pos.lat],
			bearing: pos.speed >= MIN_SPEED_KMH ? pos.course : map.getBearing(),
			pitch: 45,
			...(zoom !== undefined ? { zoom } : {}),
			duration: 80
		});
	}

	// ── Reactive stats ────────────────────────────────────────────────────────
	$: currentPos = interpPos ?? positions[currentIndex] ?? null;
	// Rounded to integer so VehicleGauges only re-renders when the displayed value changes
	$: gaugeSpeed = currentPos ? Math.round(currentPos.speed) : null;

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
			idx: i,
			path: [[p.lng, p.lat], [positions[i + 1].lng, positions[i + 1].lat]],
			speed: p.speed,
			isPast: i < currentIndex
		}));
	})();

	$: trailStart = Math.max(0, currentIndex - TRAIL_LEN);

	$: deckLayerConfigs = positions.length < 2 ? [] : [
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
			updateTriggers: { getPosition: [currentIndex, interpPos?.lat, interpPos?.lng] }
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
			map.addControl(new maplibregl.AttributionControl({ compact: true }), 'top-right');
		} else {
			map.addControl(new maplibregl.NavigationControl(), 'top-right');
			map.addControl(new maplibregl.ScaleControl({ maxWidth: 100, unit: 'metric' }), 'bottom-left');
			map.addControl(new maplibregl.AttributionControl({ compact: false }), 'bottom-right');
		}

		viewportManager = new ViewportManager(map, initialViewState);
		setViewportManager(viewportManager);
		map.on('load', () => setTimeout(() => map?.resize(), 100));

		// Pause follow on user drag or scroll-zoom; resume after 3 s of inactivity.
		// Without this, flyToPos() calls map.easeTo() every RAF frame and fights
		// the user's scroll input, making zooming feel sluggish/restricted.
		let resumeTimer: ReturnType<typeof setTimeout> | null = null;
		function onUserInteraction() {
			userInteracting = true;
			followDidSnap = false; // reset so next re-activation can snap zoom once
			if (resumeTimer) { clearTimeout(resumeTimer); resumeTimer = null; }
		}
		function onUserInteractionEnd() {
			resumeTimer = setTimeout(() => { userInteracting = false; resumeTimer = null; }, 500);
		}
		map.on('dragstart',  onUserInteraction);
		map.on('dragend',    onUserInteractionEnd);
		map.on('zoomstart',  onUserInteraction);
		map.on('zoomend',    onUserInteractionEnd);

		// LOD: when zoom bracket changes, reload the inner fine chunk at the new
		// zoom level (different table). Overview is always coarse — no change needed.
		map.on('zoom', () => {
			if (!map || coarsePositions.length === 0) return;
			const z = Math.round(map.getZoom());
			if (zoomBracket(z) === loadedBracket) {
				if (zoomDebounce) { clearTimeout(zoomDebounce); zoomDebounce = null; }
				return;
			}
			if (zoomDebounce) return;
			zoomDebounce = setTimeout(() => {
				zoomDebounce = null;
				if (map) {
					loadedBracket = zoomBracket(Math.round(map.getZoom()));
					loadInner(playheadTs, Math.round(map.getZoom()));
				}
			}, 400);
		});
	});

	onDestroy(() => {
		stopPlay();
		if (overviewController) overviewController.abort();
		if (innerController) innerController.abort();
		if (zoomDebounce) clearTimeout(zoomDebounce);
		if (scrubDebounce) clearTimeout(scrubDebounce);
		fupostaPending = null;
		viewportManager?.destroy();
		viewportManager = null;
		map?.remove();
		map = null;
	});

	function onPathClick(e: CustomEvent) {
		const { feature, coordinate, layer } = e.detail;
		if (layer?.id !== 'full-route' && layer?.id !== 'trail') return;
		if (feature?.idx === undefined || !coordinate) return;

		const idx = feature.idx as number;
		const a = positions[idx];
		const b = positions[idx + 1];
		if (!a) return;

		// Pick the endpoint spatially closer to the click coordinate
		let target = a;
		if (b) {
			const [cLng, cLat] = coordinate as [number, number];
			const distA = (a.lng - cLng) ** 2 + (a.lat - cLat) ** 2;
			const distB = (b.lng - cLng) ** 2 + (b.lat - cLat) ** 2;
			if (distB < distA) target = b;
		}

		playheadTs = target.ts;
		snapToTimestamp(playheadTs);
	}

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

			<!-- Device selector -->
			<div class="control-section">
				<label class="section-label" for="device-select">Device</label>
				<select id="device-select" class="select" bind:value={selectedDeviceId}>
					{#each data.devices as d}
						<option value={d.id}>{d.name}</option>
					{/each}
				</select>
			</div>

			<!-- Date range -->
			<div class="date-panel-wrap">
				<DatePanel bind:t_start={tStart} bind:t_end={tEnd} />
			</div>

			<button class="load-btn" on:click={() => loadAll()} disabled={loading || !selectedDeviceId}>
				{#if loading}Loading…{:else}Load Trip{/if}
			</button>

			{#if loadError}
				<div class="error">{loadError}</div>
			{/if}

			<!-- Trip stats -->
			{#if positions.length > 0}
				<div class="stats-row">
					<span class="stat"><span class="stat-val">{positions.length.toLocaleString()}</span> pts</span>
					<span class="stat"><span class="stat-val">{totalDistanceKm.toFixed(1)}</span> km</span>
					<span class="stat"><span class="stat-val">{avgSpeed.toFixed(0)}</span> avg km/h</span>
					{#if detail}<span class="stat detail-chip"><span class="stat-val">{detail}</span></span>{/if}
				</div>

				<div class="divider"></div>

				<!-- Current position info -->
				{#if currentPos}
					<div class="pos-info">
						<div class="pos-time">{fmtDate(currentPos.ts)} {fmtTime(currentPos.ts)}</div>
						<div class="pos-speed">{currentPos.speed.toFixed(0)} <span class="unit">km/h</span></div>
					</div>
				{/if}

				<!-- Scrub slider — normalized [0,1]: epoch ms too large for HTML range precision -->
				<div class="control-section">
					<input
						type="range" min="0" max="1" step="0.0001"
						value={tEnd > tStart
							? (playheadTs - tStart.getTime()) / (tEnd.getTime() - tStart.getTime())
							: 0}
						class="slider"
						on:input={(e) => {
							stopPlay();
							const t0 = tStart.getTime();
							const t1 = tEnd.getTime();
							playheadTs = t0 + +e.currentTarget.value * (t1 - t0);
							if (scrubDebounce) clearTimeout(scrubDebounce);
							scrubDebounce = setTimeout(() => {
								snapToTimestamp(playheadTs);
								// Reload inner zone if cursor jumped outside the fine window
								if (playheadTs < innerFromTs || playheadTs > innerToTs) {
									loadInner(playheadTs);
								}
							}, 200);
						}}
					/>
				</div>

				<!-- Playback controls -->
				<div class="playback-row">
					<button class="play-btn" class:playing on:click={togglePlay}>
						<span class="material-icons">{playing ? 'pause' : 'play_arrow'}</span>
					</button>

					<button class="play-btn" on:click={() => { stopPlay(); playheadTs = positions[0]?.ts ?? 0; snapToTimestamp(playheadTs); }} title="Rewind">
						<span class="material-icons">skip_previous</span>
					</button>

					<button
						class="play-btn" class:active={followMode}
						on:click={() => followMode ? (followMode = false) : enableFollow()}
						title="{followMode ? 'Disable' : 'Enable'} follow"
					>
						<span class="material-icons">navigation</span>
					</button>

					<div class="speed-group">
						<span class="speed-label">{speedMult % 1 === 0 ? speedMult.toFixed(0) : speedMult.toFixed(1)}×</span>
						<input
							type="range" min="0.5" max="60" step="0.5"
							bind:value={speedMult}
							class="speed-slider"
						/>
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
		</div>
		{/if}

		<div style="margin-top: auto;">
			<BottomMenu anchored routing={false} />
		</div>
	</div>
</div>

<style>
	:global(body) { margin: 0; padding: 0; }

	/* page-container fills the actual visible viewport (fixed, not absolute,
	   so it ignores app-layout's 100vh which overflows on mobile) */
	.page-container { position: fixed; inset: 0; overflow: hidden; }
	.map-container  { position: absolute; inset: 0; }

	.ui-container {
		z-index: 1000; position: absolute; inset: 0;
		display: flex; flex-direction: column;
		pointer-events: none;
	}
	.ui-container > :global(*) { pointer-events: auto; }

	/* Mobile: full-width overlay (mirrors Sidebar.svelte — no overflow clip) */
	.sidebar {
		pointer-events: none; width: 100%;
		height: 100%;
		display: flex; flex-direction: column;
		background: transparent; color: #eee;
	}

	/* Desktop: floating card */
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

	/* Mirrors Sidebar.svelte panel-container: flex host, overflow hidden */
	.panel-container {
		background-color: #1e1e1e;
		flex: 1 1 auto;
		display: flex; flex-direction: column;
		overflow: hidden;
		pointer-events: auto;
	}

	/* Inner scroll wrapper — mirrors DevicePanel/DatePanel pattern */
	.panel-scroll {
		flex: 1; min-height: 0; overflow-y: auto;
		padding: 14px 16px;
		overscroll-behavior: contain;
	}

	.control-section { margin-bottom: 10px; }
	.section-label { display: block; font-size: 0.8em; color: #aaa; margin-bottom: 4px; }

	.select {
		width: 100%; background: #2a2a2a; color: #eee;
		border: 1px solid #444; border-radius: 4px;
		padding: 6px 8px; font-size: 12px; box-sizing: border-box;
	}
	.select:focus { outline: none; border-color: #666; }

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

	.progress-text { font-size: 10px; color: #555; text-align: right; margin-bottom: 8px; }

	.legend-bar { height: 8px; border-radius: 3px; width: 100%; }
	.legend-labels {
		display: flex; justify-content: space-between;
		font-size: 10px; color: #888; margin-top: 2px;
	}

	:global(.maplibregl-canvas) { outline: none; }
</style>
