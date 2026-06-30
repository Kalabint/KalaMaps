<!-- Trip Replay page -->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import { beforeNavigate } from '$app/navigation';
	import maplibregl from 'maplibre-gl';
	import { browser } from '$app/environment';
	import DeckGLOverlay from '$lib/components/map/DeckGLOverlay.svelte';
	import BottomMenu from '$lib/components/BottomMenu.svelte';
	import MapShell from '$lib/components/map/MapShell.svelte';
	import SidebarLayout from '$lib/components/SidebarLayout.svelte';
	import { ViewportManager } from '$lib/utils/viewport/ViewportManager';
	import { setViewportManager } from '$lib/utils/live/deviceFollower';
	import { interpolateFix } from '$lib/utils/follow/followEngine';
	import { getInitialViewState } from '$lib/utils/viewStateUrl';
	import { viewStateStore } from '$lib/stores/viewState';
	import { turboColor } from '$lib/utils/colormap';
	import { deviceRefKey, parseDeviceRefKey } from '$lib/deviceRef';
	import DatePanel from '$lib/components/map/DatePanel.svelte';
	import VehicleGauges from '$lib/components/map/VehicleGauges.svelte';
	import FuturePositionStats from '$lib/components/map/FuturePositionStats.svelte';
	import type { SessionUser } from '$lib/types';

	interface Position {
		ts: number;
		lat: number;
		lng: number;
		speed: number;
		course: number;
		alt: number;
	}
	interface PathSegment {
		idx: number;
		path: number[][];
		speed: number;
		isPast: boolean;
	}
	interface LayerConfig {
		minZoom: number;
		maxZoom: number;
		layerName: string;
	}
	interface PageData {
		user: SessionUser;
		devices: { serverId: string; id: number; name: string }[];
		serverNames?: Record<string, string>;
		layerConfig: LayerConfig[];
		mapDefaults?: { latitude: number | null; longitude: number | null; zoom: number | null };
	}
	export let data: PageData;

	// ── Panel state ───────────────────────────────────────────────────────────
	let panelOpen = true;
	let fupostaOpen = false;

	let fupostaPos: { lat: number; lon: number; course: number; speed: number } | null = null;
	let fupostaInterval: ReturnType<typeof setInterval> | null = null;

	$: {
		if (fupostaOpen && positions.length > 0) {
			if (!fupostaInterval) {
				fupostaInterval = setInterval(() => {
					if (currentPos)
						// eslint-disable-next-line svelte/infinite-reactive-loop -- async timer update; fupostaPos is read only as a child prop, not a $: dependency
						fupostaPos = {
							lat: currentPos.lat,
							lon: currentPos.lng,
							course: currentPos.course,
							speed: currentPos.speed
						};
				}, 3000);
			}
		} else {
			if (fupostaInterval) {
				clearInterval(fupostaInterval);
				fupostaInterval = null;
			}
			if (!fupostaOpen) fupostaPos = null;
		}
	}

	// ── Device / date selection ───────────────────────────────────────────────
	// The dropdown is keyed by the composite "serverId:deviceId" so the same id on
	// two servers stays distinct; the API gets ?server= plus the numeric id.
	let selectedDeviceKey: string | null = data.devices[0]
		? deviceRefKey({ serverId: data.devices[0].serverId, deviceId: data.devices[0].id })
		: null;

	// Devices grouped under their server, for the dropdown's <optgroup>s.
	$: deviceGroups = [...groupDevicesByServer(data.devices).entries()]
		.map(([serverId, devs]) => ({ label: data.serverNames?.[serverId] || serverId, devices: devs }))
		.sort((a, b) => a.label.localeCompare(b.label));
	function groupDevicesByServer(list: PageData['devices']): Map<string, PageData['devices']> {
		const m = new Map<string, PageData['devices']>();
		for (const d of list) m.set(d.serverId, [...(m.get(d.serverId) ?? []), d]);
		return m;
	}

	const _today = new Date();
	let tStart: Date = new Date(_today.getFullYear(), _today.getMonth(), _today.getDate(), 0, 0, 0);
	let tEnd: Date = new Date();

	// ── Trip data ─────────────────────────────────────────────────────────────
	let positions: Position[] = [];
	let loading = false;
	let loadError = '';
	let maxSpeed = 1;
	let detail = '';
	let loadedBracket = -1;

	function zoomBracket(zoom: number): number {
		const idx = data.layerConfig.findIndex((l: LayerConfig) => zoom < l.maxZoom);
		return idx === -1 ? data.layerConfig.length : idx;
	}

	const COARSE_ZOOM = 4;
	const INNER_WINDOW_MS = 24 * 60 * 60 * 1000;
	const INNER_ADVANCE_MS = 6 * 60 * 60 * 1000;

	let coarsePositions: Position[] = [];
	let innerFromTs = 0;
	let innerToTs = 0;
	let innerLoading = false;

	function mergePositions(
		coarse: Position[],
		fine: Position[],
		fromTs: number,
		toTs: number
	): Position[] {
		const outside = coarse.filter((p) => p.ts < fromTs || p.ts > toTs);
		return [...outside, ...fine].sort((a, b) => a.ts - b.ts);
	}

	// ── Fetch ─────────────────────────────────────────────────────────────────
	let overviewController: AbortController | null = null;
	let innerController: AbortController | null = null;
	let zoomDebounce: ReturnType<typeof setTimeout> | null = null;
	let scrubDebounce: ReturnType<typeof setTimeout> | null = null;
	let map: maplibregl.Map | null = null;

	async function loadOverview() {
		const ref = selectedDeviceKey ? parseDeviceRefKey(selectedDeviceKey) : null;
		if (!ref) return;
		if (overviewController) overviewController.abort();
		overviewController = new AbortController();
		loading = true;
		loadError = '';
		try {
			const res = await fetch(
				`/api/trip-replay/${ref.deviceId}?server=${encodeURIComponent(ref.serverId)}&from=${encodeURIComponent(tStart.toISOString())}&to=${encodeURIComponent(tEnd.toISOString())}&zoom=${COARSE_ZOOM}`,
				{ credentials: 'include', signal: overviewController.signal }
			);
			if (!res.ok) {
				loadError = await res.text();
				return;
			}
			const body = await res.json();

			coarsePositions = body.positions;
			positions = coarsePositions;
			maxSpeed = Math.max(1, ...positions.map((p: Position) => p.speed));
			detail = body.metadata.detail;
			loadedBracket = zoomBracket(COARSE_ZOOM);

			currentIndex = 0;
			playheadTs = positions[0]?.ts ?? 0;
			interpPos = positions[0] ?? null;
			fitMap();
		} catch (e) {
			if (e instanceof Error && e.name === 'AbortError') return;
			loadError = e instanceof Error ? e.message : String(e);
		} finally {
			loading = false;
		}
	}

	async function loadInner(cursorTs: number, zoom?: number) {
		const ref = selectedDeviceKey ? parseDeviceRefKey(selectedDeviceKey) : null;
		if (!ref || coarsePositions.length === 0) return;
		if (innerController) innerController.abort();
		innerController = new AbortController();
		innerLoading = true;

		const z = zoom ?? Math.round(map?.getZoom() ?? 14);
		const from = new Date(Math.max(tStart.getTime(), cursorTs - INNER_WINDOW_MS));
		const to = new Date(Math.min(tEnd.getTime(), cursorTs + INNER_WINDOW_MS));
		innerFromTs = from.getTime();
		innerToTs = to.getTime();

		try {
			const res = await fetch(
				`/api/trip-replay/${ref.deviceId}?server=${encodeURIComponent(ref.serverId)}&from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}&zoom=${z}`,
				{ credentials: 'include', signal: innerController.signal }
			);
			if (!res.ok) return;
			const body = await res.json();
			const fine: Position[] = body.positions;

			detail = body.metadata.detail;
			maxSpeed = Math.max(1, ...coarsePositions.map((p) => p.speed), ...fine.map((p) => p.speed));
			positions = mergePositions(coarsePositions, fine, innerFromTs, innerToTs);
			snapToTimestamp(playheadTs);
		} catch (e) {
			if (e instanceof Error && e.name === 'AbortError') return;
		} finally {
			innerLoading = false;
		}
	}

	async function loadAll() {
		innerFromTs = 0;
		innerToTs = 0;
		coarsePositions = [];
		await loadOverview();
		if (positions.length > 0) loadInner(playheadTs || tStart.getTime());
	}

	function fitMap() {
		if (!map || positions.length < 2) return;
		const lngs = positions.map((p) => p.lng);
		const lats = positions.map((p) => p.lat);
		// Fit through the VM (the single camera authority) so the store/URL stay in
		// sync — a direct map.fitBounds left viewStateStore stale and follow snapped
		// back to the page's initial zoom.
		viewportManager?.fitBounds([
			[Math.min(...lngs), Math.min(...lats)],
			[Math.max(...lngs), Math.max(...lats)]
		]);
	}

	// ── Playback state ────────────────────────────────────────────────────────
	let currentIndex = 0;
	let playing = false;
	let speedMult = 1;
	// Gap fast-forward: a segment longer than GAP_MIN_MS counts as a data gap (device not
	// reporting). When skipGaps is on, it is crossed in at most GAP_MAX_WALL_MS of wall-clock
	// regardless of speedMult — but never slower than the user's chosen speed.
	let skipGaps = true;
	const GAP_MIN_MS = 60 * 1000;
	const GAP_MAX_WALL_MS = 15 * 1000;
	let playheadTs = 0;
	let lastTickAt: number | null = null;
	let rafHandle: number | null = null;
	let interpPos: Position | null = null;

	function snapToTimestamp(ts: number) {
		if (!positions.length) return;
		let lo = 0,
			hi = positions.length - 1,
			result = 0;
		while (lo <= hi) {
			const mid = (lo + hi) >> 1;
			if (positions[mid].ts <= ts) {
				result = mid;
				lo = mid + 1;
			} else {
				hi = mid - 1;
			}
		}
		if (result + 1 < positions.length) {
			const distCurr = Math.abs(positions[result].ts - ts);
			const distNext = Math.abs(positions[result + 1].ts - ts);
			if (distNext < distCurr) result++;
		}
		currentIndex = result;
		playheadTs = positions[result].ts;
		interpPos = positions[result];
	}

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

	function tick(now: number) {
		if (!playing) return;
		if (lastTickAt !== null) {
			let mult = speedMult;
			if (skipGaps) {
				const b = positions[currentIndex + 1];
				const seg = b ? b.ts - positions[currentIndex].ts : 0;
				// The multiplier that covers `seg` within the budget is seg / budget; take the
				// larger so a gap caps at GAP_MAX_WALL_MS without ever slowing normal playback.
				if (seg > GAP_MIN_MS) mult = Math.max(speedMult, seg / GAP_MAX_WALL_MS);
			}
			playheadTs += (now - lastTickAt) * mult;

			while (currentIndex < positions.length - 1 && positions[currentIndex + 1].ts <= playheadTs) {
				currentIndex++;
				// Each crossed point is a genuine fix — lets the VM measure the input
				// rate (≈ source Hz × speedMult) and scale heading smoothing to match.
				if (followMode) viewportManager?.noteInputFix();
			}

			interpPos = interpolate(currentIndex, playheadTs);

			if (currentIndex >= positions.length - 1) {
				stopPlay();
				return;
			}

			if (
				!innerLoading &&
				innerToTs < tEnd.getTime() &&
				playheadTs > innerToTs - INNER_ADVANCE_MS
			) {
				loadInner(playheadTs);
			}

			if (followMode && interpPos) {
				const snapZoom = !followDidSnap && map && map.getZoom() < 14 ? 15 : undefined;
				if (snapZoom !== undefined) followDidSnap = true;
				// Shared interpolator gives an angle-smoothed (non-stepping) heading,
				// same as live /map. Sample lagged so the camera trails the path.
				const cam = interpolateFix(positions, playheadTs - CAM_LAG_PATH_MS);
				if (cam) viewportManager?.follow(cam, snapZoom);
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
		if (rafHandle) {
			cancelAnimationFrame(rafHandle);
			rafHandle = null;
		}
		lastTickAt = null;
	}

	function togglePlay() {
		if (playing) stopPlay();
		else startPlay();
	}

	// ── Follow / 3D chase-cam ─────────────────────────────────────────────────
	// Interaction detection is NOT tracked here — ViewportManager is the single
	// camera authority and already yields while the user is interacting. The page
	// just feeds it a target every frame; VPM decides whether to honor it.
	let followMode = false;
	let followDidSnap = false;
	let viewportManager: ViewportManager | null = null;

	// Camera lags the playhead by this much of PATH TIME (so at speedMult=10 the camera
	// is 80ms wall-clock behind; at 1× it is 800ms). Causes the camera to follow the
	// actual path with a slight delay — turns lag, bearing changes lag, no whip-around.
	const CAM_LAG_PATH_MS = 800;

	function enableFollow() {
		followMode = true;
		followDidSnap = false;
		const pos = interpPos ?? positions[currentIndex];
		if (pos && map) {
			const cam = interpolateFix(positions, pos.ts) ?? {
				latitude: pos.lat,
				longitude: pos.lng,
				course: pos.course,
				speed: pos.speed
			};
			viewportManager?.follow(cam);
		}
	}

	function disableFollow() {
		followMode = false;
		viewportManager?.endFollow();
	}

	// ── Reactive stats ────────────────────────────────────────────────────────
	$: currentPos = interpPos ?? positions[currentIndex] ?? null;
	$: gaugeSpeed = currentPos ? Math.round(currentPos.speed) : null;

	$: totalDistanceKm = (() => {
		if (positions.length < 2) return 0;
		let d = 0;
		for (let i = 1; i < positions.length; i++) {
			const R = 6371,
				a = positions[i],
				b = positions[i - 1];
			const dLat = ((a.lat - b.lat) * Math.PI) / 180;
			const dLng = ((a.lng - b.lng) * Math.PI) / 180;
			const s =
				Math.sin(dLat / 2) ** 2 +
				Math.cos((b.lat * Math.PI) / 180) *
					Math.cos((a.lat * Math.PI) / 180) *
					Math.sin(dLng / 2) ** 2;
			d += R * 2 * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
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
			path: [
				[p.lng, p.lat],
				[positions[i + 1].lng, positions[i + 1].lat]
			],
			speed: p.speed,
			isPast: i < currentIndex
		}));
	})();

	$: trailStart = Math.max(0, currentIndex - TRAIL_LEN);

	// Progress bar spans the loaded data extent (first..last fix), not the requested query
	// window — so the thumb sits on a real fix at both ends, with no dead zones when the
	// window is wider than the data (e.g. the device was off for part of it).
	$: barStartTs = positions.length ? positions[0].ts : tStart.getTime();
	$: barEndTs = positions.length ? positions[positions.length - 1].ts : tEnd.getTime();

	$: deckLayerConfigs =
		positions.length < 2
			? []
			: [
					{
						id: 'full-route',
						type: 'PathLayer',
						visible: true,
						props: {
							data: pathSegments,
							getPath: (d: PathSegment) => d.path,
							getColor: (d: PathSegment) => {
								const [r, g, b] = turboColor(d.speed / maxSpeed);
								return d.isPast ? [r, g, b, 180] : [r, g, b, 50];
							},
							getWidth: 3,
							widthMinPixels: 2,
							widthMaxPixels: 24,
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
							getPath: (d: PathSegment) => d.path,
							getColor: (d: PathSegment) => {
								const [r, g, b] = turboColor(d.speed / maxSpeed);
								return [r, g, b, 255];
							},
							getWidth: 5,
							widthMinPixels: 3,
							widthMaxPixels: 36,
							capRounded: true,
							jointRounded: true
						},
						updateTriggers: { getColor: [currentIndex, maxSpeed], data: [currentIndex] }
					},
					...(currentPos
						? [
								{
									id: 'current-pos',
									type: 'ScatterplotLayer',
									visible: true,
									props: {
										data: [currentPos],
										getPosition: (d: Position) => [d.lng, d.lat],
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
								}
							]
						: [])
				];

	// ── Map setup ─────────────────────────────────────────────────────────────
	const SAFE_DEFAULT = { longitude: 8.539618213015817, latitude: 47.37807458178747, zoom: 10 };
	const defaultView = {
		longitude: data.mapDefaults?.longitude ?? SAFE_DEFAULT.longitude,
		latitude: data.mapDefaults?.latitude ?? SAFE_DEFAULT.latitude,
		zoom: data.mapDefaults?.zoom ?? SAFE_DEFAULT.zoom,
		pitch: 0,
		bearing: 0
	};

	let initialViewState = browser ? getInitialViewState(defaultView) : defaultView;
	$viewStateStore = initialViewState;

	function setupMap(m: maplibregl.Map): () => void {
		map = m;
		viewportManager = new ViewportManager(m, initialViewState);
		setViewportManager(viewportManager);

		m.on('load', () => setTimeout(() => m.resize(), 100));

		m.on('zoom', () => {
			if (!map || coarsePositions.length === 0) return;
			const z = Math.round(map.getZoom());
			if (zoomBracket(z) === loadedBracket) {
				if (zoomDebounce) {
					clearTimeout(zoomDebounce);
					zoomDebounce = null;
				}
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

		return () => {
			viewportManager?.destroy();
			viewportManager = null;
			map = null;
		};
	}

	// Quiesce the map BEFORE SvelteKit tears it down on client-side navigation. While
	// following, the chase-cam animates the camera every frame, so without this the map
	// is mid-animation/mid-render when removed — which (in the shared SPA JS context)
	// corrupts MapLibre's render/placement state and hangs the next map page. Stopping
	// play + follow here leaves the map idle at teardown, like the not-following case.
	beforeNavigate(() => {
		stopPlay();
		disableFollow();
	});

	onDestroy(() => {
		stopPlay();
		if (overviewController) overviewController.abort();
		if (innerController) innerController.abort();
		if (zoomDebounce) clearTimeout(zoomDebounce);
		if (scrubDebounce) clearTimeout(scrubDebounce);
		if (fupostaInterval) {
			clearInterval(fupostaInterval);
			fupostaInterval = null;
		}
	});

	function onPathClick(e: CustomEvent) {
		const { feature, coordinate, layer } = e.detail;
		if (layer?.id !== 'full-route' && layer?.id !== 'trail') return;
		if (feature?.idx === undefined || !coordinate) return;

		const idx = feature.idx as number;
		const a = positions[idx];
		const b = positions[idx + 1];
		if (!a) return;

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
		return new Date(ts).toLocaleTimeString([], {
			hour: '2-digit',
			minute: '2-digit',
			second: '2-digit'
		});
	}
	function fmtDate(ts: number) {
		return new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric' });
	}
</script>

<MapShell {initialViewState} onmapready={setupMap}>
	{#snippet overlay(map)}
		{#if map}
			<DeckGLOverlay {map} layerConfigs={deckLayerConfigs} on:featureClick={onPathClick} />
		{/if}
		<VehicleGauges speed={gaugeSpeed} />
		{#if fupostaOpen}
			<FuturePositionStats replayPos={fupostaPos} on:hide={() => (fupostaOpen = false)} />
		{/if}
	{/snippet}

	<SidebarLayout {panelOpen}>
		{#snippet header()}
			<div class="replay-header">
				<button
					class="panel-btn"
					class:active={panelOpen}
					on:click={() => (panelOpen = !panelOpen)}
					title="Trip controls"
				>
					<span class="material-icons">play_circle</span>
				</button>
				<span class="sidebar-title">Trip Replay</span>
				<button
					class="panel-btn"
					class:active={fupostaOpen}
					on:click={() => (fupostaOpen = !fupostaOpen)}
					title="Speed statistics"
				>
					<span class="material-icons">query_stats</span>
				</button>
			</div>
		{/snippet}

		{#snippet panel()}
			<div class="panel-scroll">
				<div class="control-section">
					<label class="section-label" for="device-select">Device</label>
					<select id="device-select" class="select" bind:value={selectedDeviceKey}>
						{#each deviceGroups as g (g.label)}
							<optgroup label={g.label}>
								{#each g.devices as d (deviceRefKey({ serverId: d.serverId, deviceId: d.id }))}
									<option value={deviceRefKey({ serverId: d.serverId, deviceId: d.id })}
										>{d.name}</option
									>
								{/each}
							</optgroup>
						{/each}
					</select>
				</div>

				<div class="date-panel-wrap">
					<DatePanel bind:t_start={tStart} bind:t_end={tEnd} />
				</div>

				<button
					class="load-btn"
					on:click={() => loadAll()}
					disabled={loading || !selectedDeviceKey}
				>
					{#if loading}Loading…{:else}Load Trip{/if}
				</button>

				{#if loadError}
					<div class="error">{loadError}</div>
				{/if}

				{#if positions.length > 0}
					<div class="stats-row">
						<span class="stat"
							><span class="stat-val">{positions.length.toLocaleString()}</span> pts</span
						>
						<span class="stat"><span class="stat-val">{totalDistanceKm.toFixed(1)}</span> km</span>
						<span class="stat"><span class="stat-val">{avgSpeed.toFixed(0)}</span> avg km/h</span>
						{#if detail}<span class="stat detail-chip"><span class="stat-val">{detail}</span></span
							>{/if}
					</div>

					<div class="divider"></div>

					{#if currentPos}
						<div class="pos-info">
							<div class="pos-time">{fmtDate(currentPos.ts)} {fmtTime(currentPos.ts)}</div>
							<div class="pos-speed">
								{currentPos.speed.toFixed(0)} <span class="unit">km/h</span>
							</div>
						</div>
					{/if}

					<div class="control-section">
						<input
							type="range"
							min="0"
							max="1"
							step="0.0001"
							value={barEndTs > barStartTs
								? (playheadTs - barStartTs) / (barEndTs - barStartTs)
								: 0}
							class="slider"
							on:input={(e) => {
								stopPlay();
								const t0 = barStartTs;
								const t1 = barEndTs;
								playheadTs = t0 + +e.currentTarget.value * (t1 - t0);
								if (scrubDebounce) clearTimeout(scrubDebounce);
								scrubDebounce = setTimeout(() => {
									snapToTimestamp(playheadTs);
									if (playheadTs < innerFromTs || playheadTs > innerToTs) {
										loadInner(playheadTs);
									}
								}, 200);
							}}
						/>
					</div>

					<div class="playback-row">
						<button class="play-btn" class:playing on:click={togglePlay}>
							<span class="material-icons">{playing ? 'pause' : 'play_arrow'}</span>
						</button>

						<button
							class="play-btn"
							on:click={() => {
								stopPlay();
								playheadTs = positions[0]?.ts ?? 0;
								snapToTimestamp(playheadTs);
							}}
							title="Rewind"
						>
							<span class="material-icons">skip_previous</span>
						</button>

						<button
							class="play-btn"
							class:active={followMode}
							on:click={() => (followMode ? (followMode = false) : enableFollow())}
							title="{followMode ? 'Disable' : 'Enable'} follow"
						>
							<span class="material-icons">navigation</span>
						</button>

						<div class="speed-group">
							<span class="speed-label"
								>{speedMult % 1 === 0 ? speedMult.toFixed(0) : speedMult.toFixed(1)}×</span
							>
							<input
								type="range"
								min="0.5"
								max="60"
								step="0.5"
								bind:value={speedMult}
								class="speed-slider"
							/>
						</div>
					</div>

					<label class="gap-toggle">
						<input type="checkbox" bind:checked={skipGaps} />
						<span>Skip data gaps (max 15s)</span>
					</label>

					<div class="progress-text">
						{currentIndex + 1} / {positions.length}
					</div>

					<div class="control-section">
						<div
							class="legend-bar"
							style="background: linear-gradient(to right,
								rgb(48,18,59), rgb(49,151,223), rgb(89,231,121),
								rgb(248,197,38), rgb(237,60,15), rgb(122,4,3))"
						></div>
						<div class="legend-labels">
							<span>0</span><span>{maxSpeed.toFixed(0)} km/h</span>
						</div>
					</div>
				{/if}
			</div>
		{/snippet}

		{#snippet bottom()}
			<BottomMenu anchored />
		{/snippet}
	</SidebarLayout>
</MapShell>

<style>
	/* ── Replay header (custom, not TopBar) ── */
	.replay-header {
		height: 56px;
		display: flex;
		align-items: center;
		padding: 0 16px;
		gap: 8px;
		color: #eee;
	}
	.sidebar-title {
		font-weight: 700;
		font-size: 1em;
		flex: 1;
		text-align: center;
	}

	.panel-btn {
		background: none;
		border: none;
		color: #9e9e9e;
		padding: 8px;
		display: flex;
		align-items: center;
		justify-content: center;
		cursor: pointer;
		border-radius: 4px;
		flex-shrink: 0;
		transition: color 0.15s;
	}
	.panel-btn:hover {
		color: #eee;
	}
	.panel-btn.active {
		color: #fff;
	}
	.panel-btn .material-icons {
		font-size: 24px;
	}

	/* ── Panel scroll wrapper ── */
	.panel-scroll {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		padding: 14px 16px;
		overscroll-behavior: contain;
	}

	.control-section {
		margin-bottom: 10px;
	}
	.section-label {
		display: block;
		font-size: 0.8em;
		color: #aaa;
		margin-bottom: 4px;
	}

	.select {
		width: 100%;
		background: #2a2a2a;
		color: #eee;
		border: 1px solid #444;
		border-radius: 4px;
		padding: 6px 8px;
		font-size: 12px;
		box-sizing: border-box;
	}
	.select:focus {
		outline: none;
		border-color: #666;
	}

	.date-panel-wrap {
		position: relative;
		margin-bottom: 10px;
	}
	.date-panel-wrap :global(.date-panel) {
		position: static !important;
		width: 100% !important;
		box-shadow: none !important;
		border-radius: 4px !important;
	}

	.load-btn {
		width: 100%;
		padding: 8px;
		background: #4a90e2;
		color: #fff;
		border: none;
		border-radius: 4px;
		cursor: pointer;
		font-size: 13px;
		font-weight: 600;
		margin-bottom: 8px;
		transition: background 0.15s;
	}
	.load-btn:hover:not(:disabled) {
		background: #5a9fe8;
	}
	.load-btn:disabled {
		background: #333;
		color: #666;
		cursor: default;
	}

	.error {
		color: #ff6b6b;
		font-size: 11px;
		margin-bottom: 8px;
	}

	.stats-row {
		display: flex;
		gap: 8px;
		margin-bottom: 10px;
		font-size: 11px;
		color: #aaa;
		flex-wrap: wrap;
	}
	.stat {
		flex: 1;
		background: #2a2a2a;
		border-radius: 4px;
		padding: 6px;
		text-align: center;
		min-width: 48px;
	}
	.stat-val {
		display: block;
		font-size: 14px;
		font-weight: 700;
		color: #eee;
	}
	.detail-chip .stat-val {
		font-size: 11px;
		color: #4a90e2;
	}

	.divider {
		height: 1px;
		background: #333;
		margin: 10px 0;
	}

	.pos-info {
		display: flex;
		justify-content: space-between;
		align-items: baseline;
		margin-bottom: 8px;
	}
	.pos-time {
		font-size: 11px;
		color: #aaa;
	}
	.pos-speed {
		font-size: 20px;
		font-weight: 700;
		color: #eee;
	}
	.unit {
		font-size: 11px;
		font-weight: 400;
		color: #888;
	}

	.slider {
		width: 100%;
		accent-color: #4a90e2;
	}

	.playback-row {
		display: flex;
		align-items: center;
		gap: 6px;
		margin-bottom: 8px;
	}
	.play-btn {
		background: #2a2a2a;
		border: 1px solid #444;
		border-radius: 4px;
		color: #eee;
		cursor: pointer;
		padding: 4px 8px;
		display: flex;
		align-items: center;
		transition: background 0.15s;
	}
	.play-btn .material-icons {
		font-size: 20px;
	}
	.play-btn:hover {
		background: #333;
	}
	.play-btn.playing,
	.play-btn.active {
		background: #4a90e2;
		border-color: #4a90e2;
	}

	.speed-group {
		display: flex;
		align-items: center;
		gap: 6px;
		margin-left: auto;
	}
	.speed-label {
		font-size: 11px;
		color: #eee;
		min-width: 32px;
		text-align: right;
	}
	.speed-slider {
		width: 90px;
		accent-color: #4a90e2;
		cursor: pointer;
	}

	.progress-text {
		font-size: 10px;
		color: #555;
		text-align: right;
		margin-bottom: 8px;
	}

	.gap-toggle {
		display: flex;
		align-items: center;
		gap: 6px;
		font-size: 11px;
		color: #555;
		margin-bottom: 6px;
		cursor: pointer;
		user-select: none;
	}

	.gap-toggle input {
		cursor: pointer;
	}

	.legend-bar {
		height: 8px;
		border-radius: 3px;
		width: 100%;
	}
	.legend-labels {
		display: flex;
		justify-content: space-between;
		font-size: 10px;
		color: #888;
		margin-top: 2px;
	}

	:global(.maplibregl-canvas) {
		outline: none;
	}
</style>
