<!-- Trip Replay page -->
<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { get } from 'svelte/store';
	import { beforeNavigate } from '$app/navigation';
	import { page } from '$app/stores';
	import maplibregl from 'maplibre-gl';
	import { browser } from '$app/environment';
	import DeckGLOverlay from '$lib/components/map/DeckGLOverlay.svelte';
	import BottomMenu from '$lib/components/BottomMenu.svelte';
	import MapShell from '$lib/components/map/MapShell.svelte';
	import SidebarLayout from '$lib/components/SidebarLayout.svelte';
	import { ViewportManager } from '$lib/utils/viewport/ViewportManager';
	import '$lib/utils/live/deviceFollower'; // wake-lock on follow (side-effect)
	import { splineFix, splinePoint } from '$lib/utils/follow/followEngine';
	import { PlaybackClock } from '$lib/utils/follow/playbackClock';
	import {
		COARSE_ZOOM,
		LodTrackLoader,
		type LodResult,
		type Rect,
		type TrackPoint
	} from '$lib/utils/follow/trackLod';
	import { trackParams, tripReplayUrl } from '$lib/utils/tripReplayApi';
	import {
		buildTrackSegments,
		chordGated,
		trackSegment,
		nearestEndpointIndex,
		type TrackSegment
	} from '$lib/utils/follow/pathClick';
	import { createBurstDebounce } from '$lib/utils/follow/refineScheduler';
	import { linkedTrip, urlSlice } from '$lib/utils/urlState';
	import { getInitialViewState } from '$lib/utils/viewStateUrl';
	import { viewStateStore } from '$lib/stores/viewState';
	import { turboColor } from '$lib/utils/colormap';
	import { deviceRefKey, type DeviceRef } from '$lib/deviceRef';
	import TrackRange from '$lib/components/stats/TrackRange.svelte';
	import StatsPanel from '$lib/components/stats/StatsPanel.svelte';
	import DevicePanel from '$lib/components/map/DevicePanel.svelte';
	import DriveList, { type Drive } from '$lib/components/stats/DriveList.svelte';
	import { selectedDevices, selectStartDevice } from '$lib/stores/devices';
	import { loadDeviceDetails } from '$lib/stores/deviceInfo';
	import { showDisabledDevices } from '$lib/stores/ui';
	import { setDeviceOrder } from '$lib/utils/deviceColor';
	import { frameTrack } from '$lib/stores/pointRoute';
	import { newFade, TileFadeExtension } from '$lib/utils/tileFade';
	import { USER_PREFS_DEFAULTS } from '$lib/userPrefs';
	import type { FrontendDevice } from '../layout-helpers';
	import TripLinks from '$lib/components/TripLinks.svelte';
	import VehicleGauges from '$lib/components/map/VehicleGauges.svelte';
	import FuturePositionStats from '$lib/components/map/FuturePositionStats.svelte';
	import type { SessionUser } from '$lib/types';

	type Position = TrackPoint;
	interface LayerConfig {
		minZoom: number;
		maxZoom: number;
		layerName: string;
	}
	interface PageData {
		user: SessionUser;
		devices: FrontendDevice[];
		serverNames?: Record<string, string>;
		layerConfig: LayerConfig[];
		mapDefaults: { latitude: number; longitude: number; zoom: number };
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

	// ── Linked trip ───────────────────────────────────────────────────────────
	/**
	 * A trip picked on the map page (PointRoutePanel) links here carrying the
	 * three things loadAll needs, so it opens instead of the user hunting for it
	 * again in the device and date pickers.
	 *
	 * Resolved at init, not in onMount: TrackRange's DatePanel copies t_start/t_end into its own
	 * $state when it is created, which happens before the parent's onMount, and its
	 * $effect pushes that copy straight back. Setting the dates afterwards loaded
	 * the right trip but left the pickers reading today, so a second Load Trip
	 * fetched a different window than the one on screen.
	 *
	 * Read through $page rather than window.location so the server render and the
	 * hydrated client agree. linkedTrip checks the device against the authorized
	 * list.
	 */
	const tripUrl = urlSlice('trip');
	const link = linkedTrip(get(page).url, data.devices);

	// ── Device / date selection ───────────────────────────────────────────────
	// The device list is /map's DevicePanel over the shared selectedDevices, and
	// Replay replays one device: a row click picks it alone (onpick), and a tick
	// beside the picked one replaces it (the subscription in onMount). The device
	// is the last one selected.
	//
	// The page opens on the link's device, else the main device, else the first;
	// leaving puts back the selection it replaced, as Route analysis does. A
	// link may name a device with no trip window (what the statistics hub writes):
	// that device is still the one the page opens on.
	$: hideDisabledPref = (data.user?.prefs ?? USER_PREFS_DEFAULTS).hideDisabledDevices;
	$: visibleDevices = data.devices.filter(
		(d) => !hideDisabledPref || $showDisabledDevices || !d.disabled
	);
	$: setDeviceOrder(data.devices.map((d) => ({ serverId: d.serverId, deviceId: d.id })));
	$: disabledCount = hideDisabledPref ? data.devices.filter((d) => d.disabled).length : 0;
	$: device = $selectedDevices.at(-1) ?? null;
	$: selectedDeviceKey = device ? deviceRefKey(device) : null;
	const pickDevice = (ref: DeviceRef) => selectedDevices.setAll([ref]);

	const _today = new Date();
	let tStart: Date = link?.window
		? new Date(link.window.from)
		: new Date(_today.getFullYear(), _today.getMonth(), _today.getDate(), 0, 0, 0);
	let tEnd: Date = link?.window ? new Date(link.window.to) : new Date();

	// ── Trip data ─────────────────────────────────────────────────────────────
	let positions: Position[] = [];
	// The coarse skeleton — a stable reference across viewport/playhead patch merges
	// (only overview/append/tail replace it). Trip summaries (distance, avg, max
	// speed) derive from this so a viewport refine does not re-run O(N) over the
	// whole track. Assigned only when the reference changes: a plain `$:` invalidates
	// on any assignment, so re-assigning the same array every emit would defeat it.
	let basePositions: Position[] = [];
	// Odometer distance (Traccar totalDistance) for the loaded window, captured from
	// the overview response — LOD-independent, so the trip distance/avg speed stay
	// stable as the skeleton re-thins. null → fall back to haversine over the base.
	let serverDistanceKm: number | null = null;
	let loading = false;
	let loadError = '';
	let maxSpeed = 1;
	let detail = '';
	/** The window on screen, for TripLinks: the pickers may have moved on since Load. */
	let loaded: (DeviceRef & { from: number; to: number }) | null = null;

	let scrubDebounce: ReturnType<typeof setTimeout> | null = null;
	let map: maplibregl.Map | null = null;

	function maxSpeedOf(list: Position[]): number {
		let m = 1;
		for (const p of list) if (p.speed > m) m = p.speed;
		return m;
	}

	/**
	 * One track window of `ref` from the endpoint. distanceKm is the window's
	 * odometer distance, which the endpoint sends only for a coarse full window.
	 */
	async function fetchTrack(
		ref: DeviceRef,
		from: Date,
		to: Date,
		zoom: number,
		signal?: AbortSignal,
		bbox?: Rect
	): Promise<LodResult & { distanceKm: number | null }> {
		const res = await fetch(
			tripReplayUrl(ref.deviceId, ref.serverId, '', trackParams(from, to, zoom, bbox)),
			{ credentials: 'include', signal }
		);
		if (!res.ok) throw new Error(await res.text());
		const body = await res.json();
		const km = body.metadata?.distanceKm;
		return {
			positions: body.positions,
			detail: body.metadata.detail,
			distanceKm: typeof km === 'number' ? km : null
		};
	}

	// The loaded window as skeleton + fine inner windows via the shared LOD
	// loader (same machinery as /tripshare); this page only supplies its endpoint
	// + sink. Its fetches are the loaded trip's device, not the list's.
	const loader = new LodTrackLoader({
		layerConfig: data.layerConfig,
		fetchWindow: (from, to, zoom, signal, bbox) => {
			if (!loaded) return Promise.reject(new Error('No trip loaded'));
			return fetchTrack(loaded, from, to, zoom, signal, bbox);
		},
		onData: (pos, det, base) => {
			positions = pos;
			detail = det;
			// Only when the skeleton actually changed (structural emit) — a viewport/
			// playhead patch emit reuses the same `base` reference, and re-assigning it
			// would re-trigger the O(N) summary reactives (totalDistanceKm/avgSpeed).
			if (base !== basePositions) {
				basePositions = base;
				maxSpeed = maxSpeedOf(base);
			}
			if (pos.length) {
				playheadTs = Math.min(Math.max(playheadTs, pos[0].ts), pos[pos.length - 1].ts);
				clock.seek(playheadTs);
				currentIndex = clock.currentIndex;
				interpPos = interpolate(currentIndex, playheadTs);
			}
		}
	});

	/**
	 * The whole window at FIT_ZOOM (32 m detail; the endpoint caps a window's rows
	 * and steps coarser past that) is the skeleton: drawn at once, faded in, and
	 * framed, then viewport patches refine it. The COARSE_ZOOM overview is only a
	 * drive's first and last fix, metres apart on a round trip; it is still asked
	 * for, for the odometer distance only it carries.
	 */
	const FIT_ZOOM = 14;
	/** Framing margin, a share of the track's span on each side: the trip in its surroundings. */
	const FRAME_MARGIN = 0.2;
	/** The track layers' fade-in: the track cloud's tile fade, one Fade per loaded trip. */
	const FADE_EXT = [new TileFadeExtension()];
	let tripFade = newFade();

	let loadCtl: AbortController | null = null;
	/** Loads [from, to] of the selected device: Load Trip's TrackRange window, or a drive's. */
	async function loadAll(from: Date, to: Date) {
		// The store, not `device`: onMount's link load runs before the `$:` catches up.
		const ref = get(selectedDevices).at(-1);
		if (!ref) return;
		loadCtl?.abort();
		const ctl = (loadCtl = new AbortController());
		loading = true;
		loadError = '';
		try {
			const [whole, coarse] = await Promise.all([
				fetchTrack(ref, from, to, FIT_ZOOM, ctl.signal),
				fetchTrack(ref, from, to, COARSE_ZOOM, ctl.signal)
			]);
			serverDistanceKm = coarse.distanceKm;
			// The loaded window is the page's link: reopen, send, or open in route analysis.
			tripUrl.write({ device: deviceRefKey(ref), from: from.toISOString(), to: to.toISOString() });
			loaded = { ...ref, from: from.getTime(), to: to.getTime() };
			tripFade = newFade();
			loader.seedOverview(whole.positions, whole.detail, from, to);
			const pos = whole.positions;
			currentIndex = 0;
			playheadTs = pos[0]?.ts ?? 0;
			clock.seek(playheadTs);
			interpPos = pos[0] ?? null;
			// Through the VM (the single camera authority) so the store/URL stay in sync.
			if (viewportManager && pos.length >= 2) frameTrack(viewportManager, pos, FRAME_MARGIN);
			if (pos.length > 0) loader.requestInner(playheadTs, mapZoom());
		} catch (e) {
			if (e instanceof Error && e.name === 'AbortError') return;
			loadError = e instanceof Error ? e.message : String(e);
		} finally {
			if (loadCtl === ctl) loading = false;
		}
	}

	// The device and the window are already set from the link at init; the load is
	// the one part that has to wait for the map and the loader to exist.
	onMount(() => {
		const restoreSelection = selectStartDevice(
			[link ? deviceRefKey(link.device) : null, data.user?.prefs?.mainDevice, firstDeviceKey()],
			data.devices.map((d) => ({ serverId: d.serverId, deviceId: d.id }))
		);
		// One device: a tick beside the picked one replaces it.
		const unsubscribe = selectedDevices.subscribe((sel) => {
			if (sel.length > 1) selectedDevices.setAll([sel[sel.length - 1]]);
		});
		// Row detail (last seen, battery) for the DevicePanel, as /map loads it.
		void loadDeviceDetails();
		if (link?.window) void loadAll(tStart, tEnd);
		return () => {
			unsubscribe();
			restoreSelection();
		};
	});
	function firstDeviceKey(): string | null {
		const d = data.devices[0];
		return d ? deviceRefKey({ serverId: d.serverId, deviceId: d.id }) : null;
	}

	/** A row of the drive list: its window, loaded as a link to it is. */
	const pickDrive = (d: Drive) => void loadAll(new Date(d.startedAt), new Date(d.endedAt));
	// The loaded window's row, while the list shows its device.
	$: loadedRow = loaded && selectedDeviceKey === deviceRefKey(loaded) ? loaded.from : null;

	function mapZoom(): number {
		return map?.getZoom() ?? 14;
	}

	// ── Playback state ────────────────────────────────────────────────────────
	// The playhead advance (speed ×, gap fast-forward, crossing signals) lives in
	// the shared PlaybackClock; this page mirrors its per-frame state into the
	// reactive vars the template binds to.
	let currentIndex = 0;
	let playing = false;
	let speedMult = 1;
	let skipGaps = true;
	let playheadTs = 0;
	let interpPos: Position | null = null;

	const clock = new PlaybackClock({
		positions: () => positions,
		onFrame: (ts, idx, crossed) => {
			playheadTs = ts;
			currentIndex = idx;
			interpPos = interpolate(idx, ts);
			// Each crossed point is a genuine fix — lets the VM measure the input
			// rate (≈ source Hz × speedMult) and scale heading smoothing to match.
			if (followMode) for (let i = 0; i < crossed; i++) viewportManager?.noteInputFix();
			if (followMode) viewportManager?.followNow();
			loader.maybeAdvance(ts, mapZoom());
		},
		onEnd: () => {
			playing = false;
		}
	});
	$: clock.speedMult = speedMult;
	$: clock.skipGaps = skipGaps;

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
		clock.seek(playheadTs);
		interpPos = positions[result];
	}

	function interpolate(idx: number, ts: number): Position {
		const a = positions[idx];
		const b = positions[idx + 1];
		if (!b || b.ts === a.ts) return a;
		const t = Math.min(1, (ts - a.ts) / (b.ts - a.ts));
		return {
			ts,
			...splinePoint(positions, idx, ts),
			speed: a.speed + (b.speed - a.speed) * t,
			course: a.course,
			alt: a.alt + (b.alt - a.alt) * t
		};
	}

	function startPlay() {
		if (positions.length < 2) return;
		clock.play(playheadTs);
		playing = clock.playing;
	}

	function stopPlay() {
		clock.pause();
		playing = false;
	}

	function togglePlay() {
		if (playing) stopPlay();
		else startPlay();
	}

	// ── Follow / 3D chase-cam ─────────────────────────────────────────────────
	// The ViewportManager owns the whole follow path (per-frame loop, heading
	// spring, gesture yield + 2 s auto-resume, double-click hard-disengage).
	// This page only hands it a target source: splineFix at the playhead, the
	// marker's own position.
	let followMode = false;
	let viewportManager: ViewportManager | null = null;

	function enableFollow() {
		followMode = true;
		viewportManager?.beginFollow(() =>
			positions.length ? splineFix(positions, clock.playheadTs) : null
		);
	}

	function disableFollow() {
		followMode = false;
		viewportManager?.endFollow();
	}

	$: viewportManager?.setFollowFocus(playing ? 2 / 3 : 0.5);

	// ── Reactive stats ────────────────────────────────────────────────────────
	$: currentPos = interpPos ?? positions[currentIndex] ?? null;
	$: gaugeSpeed = currentPos ? Math.round(currentPos.speed) : null;

	// Haversine over the stable base — the fallback when the odometer is absent. Over
	// the base, not `positions`, so a viewport patch never re-runs this O(N) loop.
	$: haversineKmBase = (() => {
		if (basePositions.length < 2) return 0;
		let d = 0;
		for (let i = 1; i < basePositions.length; i++) {
			const R = 6371,
				a = basePositions[i],
				b = basePositions[i - 1];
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
	$: tripDurationH =
		basePositions.length >= 2
			? (basePositions[basePositions.length - 1].ts - basePositions[0].ts) / 3_600_000
			: 0;
	// Prefer the odometer (Traccar totalDistance): LOD-independent, so it stays put as
	// the skeleton re-thins, where haversine over coarse points underestimates and jitters.
	$: totalDistanceKm = serverDistanceKm ?? haversineKmBase;

	// Odometer distance over trip duration — LOD-independent and stable; the point-
	// speed mean is a density-biased fallback when the odometer is absent.
	$: avgSpeed =
		serverDistanceKm != null && tripDurationH > 0
			? serverDistanceKm / tripDurationH
			: basePositions.length
				? basePositions.reduce((s, p) => s + p.speed, 0) / basePositions.length
				: 0;

	// ── Layer config ──────────────────────────────────────────────────────────
	const TRAIL_LEN = 120;

	// Shared {idx, path, speed} builder. maxSegLenDeg is the chord gate (see
	// buildTrackSegments), set on camera settle. Past/future colouring is NOT baked
	// into the segments here — it lives in the getColor accessor keyed on
	// currentIndex through updateTriggers, so a playback frame RECOLOURS without
	// rebuilding the segment array. Rebuilding it per frame was O(positions)
	// allocation at 60 fps over a whole corridor — the play-mode lag and OOM.
	let maxSegLenDeg = Infinity;
	$: pathSegments = buildTrackSegments(positions, maxSegLenDeg);
	// The segment under the playhead, drawn even when the chord gate drops it.
	$: gatedCurrent =
		currentIndex + 1 < positions.length &&
		chordGated(positions[currentIndex], positions[currentIndex + 1], maxSegLenDeg)
			? [trackSegment(positions, currentIndex)]
			: [];

	$: trailStart = Math.max(0, currentIndex - TRAIL_LEN);

	// Progress bar spans the loaded data extent (first..last fix), not the requested query
	// window — so the thumb sits on a real fix at both ends, with no dead zones when the
	// window is wider than the data (e.g. the device was off for part of it).
	$: barStartTs = positions.length ? positions[0].ts : tStart.getTime();
	$: barEndTs = positions.length ? positions[positions.length - 1].ts : tEnd.getTime();

	// isPast read live from currentIndex here (not baked into the segment), re-run
	// by the getColor updateTrigger without a rebuild.
	const routeProps = {
		getPath: (d: TrackSegment) => d.path,
		getColor: (d: TrackSegment) => {
			const [r, g, b] = turboColor(d.speed / maxSpeed);
			return d.idx < currentIndex ? [r, g, b, 180] : [r, g, b, 50];
		},
		getWidth: 3,
		widthMinPixels: 2,
		widthMaxPixels: 24,
		capRounded: true,
		jointRounded: true
	};

	$: deckLayerConfigs =
		positions.length < 2
			? []
			: [
					{
						id: 'full-route',
						type: 'PathLayer',
						visible: true,
						extensions: FADE_EXT,
						props: { ...routeProps, tileFade: tripFade, data: pathSegments },
						updateTriggers: { getColor: [currentIndex, maxSpeed] }
					},
					{
						id: 'current-segment',
						type: 'PathLayer',
						visible: gatedCurrent.length > 0,
						extensions: FADE_EXT,
						props: { ...routeProps, tileFade: tripFade, data: gatedCurrent },
						updateTriggers: { getColor: [currentIndex, maxSpeed] }
					},
					{
						id: 'trail',
						type: 'PathLayer',
						visible: true,
						extensions: FADE_EXT,
						props: {
							tileFade: tripFade,
							// By idx, not a plain slice: the chord gate drops segments, so array
							// position no longer equals the fix index trailStart/currentIndex are in.
							data: pathSegments.filter((s) => s.idx >= trailStart && s.idx < currentIndex),
							getPath: (d: TrackSegment) => d.path,
							getColor: (d: TrackSegment) => {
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
									extensions: FADE_EXT,
									props: {
										tileFade: tripFade,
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
	const defaultView = {
		longitude: data.mapDefaults.longitude,
		latitude: data.mapDefaults.latitude,
		zoom: data.mapDefaults.zoom,
		pitch: 0,
		bearing: 0
	};

	let initialViewState = browser ? getInitialViewState(defaultView) : defaultView;
	$viewStateStore = initialViewState;

	function setupMap(m: maplibregl.Map): () => void {
		map = m;
		viewportManager = new ViewportManager(m, initialViewState, {
			engageZoomMin: 15,
			onFollowDisengage: () => (followMode = false)
		});

		m.on('load', () => setTimeout(() => m.resize(), 100));

		// Camera settled (pan, zoom, follow step) → refine the bbox the map SHOWS at
		// the current zoom's LOD (viewport-anchored; the loader no-ops when already
		// covered at this-or-finer detail). Replaces the zoom-bracket handler, which
		// was playhead-anchored: zooming into any region away from the playhead never
		// refined it. Burst-debounced WITH a max-wait — a following camera fires
		// moveend ~60/s and a plain debounce never elapses (see refineScheduler).
		m.on('moveend', () => refineScheduler.schedule());

		return () => {
			refineScheduler.cancel();
			viewportManager?.destroy();
			viewportManager = null;
			map = null;
		};
	}

	// Server-side exact-geometry visibility (bbox), so criss-crossing lines whose
	// points all sit outside a tight zoom still refine.
	const refineScheduler = createBurstDebounce(refineVisible);
	function refineVisible(): void {
		if (!map || !loader.hasOverview) return;
		const b = map.getBounds();
		// Chord gate threshold: 2× the viewport diagonal. Only reassigned when it
		// changes by >15% (a zoom, not a pan) — a pan reassigning the same value still
		// invalidates `$: pathSegments` and re-tessellates the WHOLE PathLayer (the
		// A lag trace: 44 of 45 full rebuilds were pan-settles reassigning an
		// unchanged threshold over the whole-track segment set).
		const diag = 2 * Math.hypot(b.getEast() - b.getWest(), b.getNorth() - b.getSouth());
		if (!Number.isFinite(maxSegLenDeg) || Math.abs(diag - maxSegLenDeg) > maxSegLenDeg * 0.15) {
			maxSegLenDeg = diag;
		}
		loader.requestVisible(
			{ west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() },
			mapZoom()
		);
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
		loader.destroy();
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

		const targetIdx = nearestEndpointIndex(positions, feature.idx as number, coordinate);
		if (targetIdx === null) return;
		playheadTs = positions[targetIdx].ts;
		snapToTimestamp(playheadTs);
		// Load fine detail around the clicked spot when it falls outside the loaded
		// window — the same idiom the timeline slider uses.
		if (loader.isOutsideInner(playheadTs)) loader.requestInner(playheadTs, mapZoom());
	}

	// 24-hour local time (hour12:false), ISO ordering — pairs with fmtDate for a
	// full YYYY-MM-DD HH:MM:SS stamp so the year is never ambiguous on a long trip.
	function fmtTime(ts: number) {
		return new Date(ts).toLocaleTimeString([], {
			hour: '2-digit',
			minute: '2-digit',
			second: '2-digit',
			hour12: false
		});
	}
	// ISO date (en-CA → YYYY-MM-DD) in local time, so the year shows.
	function fmtDate(ts: number) {
		return new Date(ts).toLocaleDateString('en-CA');
	}
</script>

<svelte:head>
	<title>KalaMaps - Trip Replay</title>
</svelte:head>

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
			<!-- /map's and Route analysis's panel: the range above the device list. -->
			<div class="column">
				<StatsPanel>
					{#if loaded}<div class="links"><TripLinks trip={loaded} /></div>{/if}
					<TrackRange bind:t_start={tStart} bind:t_end={tEnd} />
					<DevicePanel
						devices={visibleDevices}
						serverNames={data.serverNames ?? {}}
						prefs={data.user?.prefs ?? USER_PREFS_DEFAULTS}
						{disabledCount}
						colorDots
						searchable
						onpick={pickDevice}
						on:setAll={(e) => selectedDevices.setAll(e.detail)}
						on:setNone={() => selectedDevices.clear()}
					/>
					{#if selectedDeviceKey}
						<div class="drive-scroll km-scroll">
							<DriveList
								device={selectedDeviceKey}
								range={{ from: tStart.getTime(), to: tEnd.getTime() }}
								open={loadedRow}
								onselect={pickDrive}
							/>
						</div>
						<!-- Load Trip loads the range as it stands; stats and playback for the loaded trip. -->
						<div class="controls km-scroll">
							<button
								class="load-btn"
								on:click={() => loadAll(tStart, tEnd)}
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
									<span class="stat"
										><span class="stat-val">{totalDistanceKm.toFixed(1)}</span> km</span
									>
									<span class="stat"
										><span class="stat-val">{avgSpeed.toFixed(0)}</span> avg km/h</span
									>
									{#if detail}<span class="stat detail-chip"
											><span class="stat-val">{detail}</span></span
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
												if (loader.isOutsideInner(playheadTs)) {
													loader.requestInner(playheadTs, mapZoom());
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
										on:click={() => (followMode ? disableFollow() : enableFollow())}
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
					{/if}
				</StatsPanel>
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

	/* ── Panel column (StatsPanel: the device list takes half the free height) ── */
	.links {
		padding: 10px 16px 0;
	}
	/* The drives take the other half; the controls keep their height until the
	   two lists reach their minimum, then scroll themselves. */
	.drive-scroll {
		flex: 1 1 0;
		min-height: 160px;
		overflow-y: auto;
		padding: 10px 16px 0;
		border-top: 2px solid #525252;
		overscroll-behavior: contain;
	}
	.controls {
		flex: 0 1 auto;
		min-height: 0;
		overflow-y: auto;
		padding: 10px 16px;
		overscroll-behavior: contain;
	}
	/* The column is the whole panel, here on a phone too: StatsPanel caps itself
	   at 60dvh for a sheet over the map, which Replay's panel is not. */
	.column {
		display: contents;
	}
	/* Phone: StatsPanel scrolls as a whole; the drives get a bounded scroller. */
	@media (max-width: 1023px) {
		/* div.sp: one notch above StatsPanel's own .sp rule, whatever the bundle order. */
		.column > :global(div.sp) {
			min-height: 0;
			max-height: none;
		}
		.drive-scroll {
			flex: 0 0 auto;
			max-height: 30vh;
			max-height: 30dvh;
		}
	}

	.control-section {
		margin-bottom: 10px;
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
