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
	import SidebarLayout, { sidebarCover } from '$lib/components/SidebarLayout.svelte';
	import { isMobile } from '$lib/stores/ui';
	import { ViewportManager } from '$lib/utils/viewport/ViewportManager';
	import '$lib/utils/live/deviceFollower'; // wake-lock on follow (side-effect)
	import { escStopsFollow } from '$lib/utils/follow/escStopsFollow';
	import { CoarseHold } from '$lib/utils/follow/coarseHold';
	import { trackPoint, trackSample } from '$lib/utils/follow/trackMotion';
	import { PlaybackClock } from '$lib/utils/follow/playbackClock';
	import {
		COARSE_ZOOM,
		LodTrackLoader,
		type LodResult,
		type Rect,
		type TrackPoint
	} from '$lib/utils/follow/trackLod';
	import { FIT_ZOOM, fetchTrackWindow } from '$lib/utils/tripReplayApi';
	import {
		buildTrackSegments,
		chordGated,
		trackSegment,
		nearestEndpointIndex,
		type TrackSegment
	} from '$lib/utils/follow/pathClick';
	import { chevronConfig } from '$lib/utils/chevronLayer';
	import { createBurstDebounce } from '$lib/utils/follow/refineScheduler';
	import { linkedTrip, urlSlice } from '$lib/utils/urlState';
	import { getInitialViewState } from '$lib/utils/viewStateUrl';
	import { viewStateStore } from '$lib/stores/viewState';
	import { turboColor } from '$lib/utils/colormap';
	import { deviceRefKey, type DeviceRef } from '$lib/deviceRef';
	import FoldLine from '$lib/components/stats/FoldLine.svelte';
	import DevicePanel, { listDevices } from '$lib/components/map/DevicePanel.svelte';
	import { drivesInWindow, routeAnalysisLinked } from '$lib/utils/driveWindow';
	import DriveList, { type Drive, type DriveFeed } from '$lib/components/stats/DriveList.svelte';
	import MergedDrives from '$lib/components/stats/MergedDrives.svelte';
	import { fmtDuration, fmtDistance } from '$lib/utils/route_eta.js';
	import { deviceCss } from '$lib/utils/deviceColor';
	import { selectedDevices, selectStartDevice } from '$lib/stores/devices';
	import { dayLabel } from '$lib/utils/dayLabel';
	import { clockAt, isoLocal, whenLabel } from '$lib/utils/dateLabels';
	import { showDisabledDevices } from '$lib/stores/ui';
	import { frameTracks } from '$lib/stores/pointRoute';
	import { applySweep, type DriveMarks } from '$lib/utils/driveMarks';
	import { USER_PREFS_DEFAULTS } from '$lib/userPrefs';
	import type { FrontendDevice } from '../layout-helpers';
	import TripLinks from '$lib/components/TripLinks.svelte';
	import { driveSeries, nearestIndex } from '$lib/components/stats/DriveChart.svelte';
	import VehicleGauges from '$lib/components/map/VehicleGauges.svelte';
	import { RPM_HOLD_MS } from '$lib/utils/rpmDial';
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
	/** The sidebar column: on desktop it floats over the left of the map. */
	let sidebarEl: HTMLDivElement | undefined;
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

	// ── The panel's steps: range, devices, drives ─────────────────────────────
	// The device list is /map's DevicePanel over the shared selectedDevices. Its
	// ticks select several, whose drives all list; a row click picks one device
	// alone (onpick) and folds the list to its name. A drive loads for its own
	// device and leaves the list open to pick the next; Load Trip loads the range,
	// folds the list to "whole range" and takes exactly one device.
	//
	// The page opens on the link's device, else the main device, else the first;
	// leaving puts back the selection it replaced, as Route analysis does. A
	// link may name a device with no trip window (what the statistics hub writes):
	// that device is still the one the page opens on.
	$: prefs = data.user?.prefs ?? USER_PREFS_DEFAULTS;
	$: ({ devices: visibleDevices, disabledCount } = listDevices(
		data.devices,
		prefs,
		$showDisabledDevices
	));
	/** The one device Load Trip loads; null with none or several selected. */
	$: single = $selectedDevices.length === 1 ? $selectedDevices[0] : null;
	const nameOf = (ref: DeviceRef) =>
		data.devices.find((d) => d.serverId === ref.serverId && d.id === ref.deviceId)?.name ??
		`Device ${ref.deviceId}`;

	/** Each step folds to its line once done, and a tap on the line opens it again. */
	let devicesOpen = true;
	let drivesOpen = true;
	/**
	 * A window too low for the steps and the playback under them (a phone held
	 * sideways): the playback then scrolls with the steps.
	 */
	const LOW_WINDOW = '(max-height: 750px)';
	let low = false;
	onMount(() => {
		const mq = window.matchMedia(LOW_WINDOW);
		const update = () => (low = mq.matches);
		update();
		mq.addEventListener('change', update);
		return () => mq.removeEventListener('change', update);
	});
	/** Several devices' drives: one list in time order, or one list per device. This visit only. */
	let byDevice = false;
	/** Each ticked device's list as it reports itself; the merged list reads them. */
	let feeds: Record<string, DriveFeed> = {};
	function pickDevice(ref: DeviceRef): void {
		selectedDevices.setAll([ref]);
		devicesOpen = false;
	}
	/** The ticked devices' drives as the lists report them, for the pinned count bar. */
	$: peekFeeds = $selectedDevices.flatMap((r) => feeds[deviceRefKey(r)] ?? []);
	$: peekDrives = peekFeeds.flatMap((f) => f.drives);
	$: peekMore = peekFeeds.length < $selectedDevices.length || peekFeeds.some((f) => !f.done);
	$: peekText = `${peekDrives.length}${peekMore ? '+' : ''} ${peekDrives.length === 1 ? 'drive' : 'drives'} · ${fmtDistance(
		peekDrives.reduce((a, d) => a + d.distanceM, 0)
	)} · ${fmtDuration(peekDrives.reduce((a, d) => a + d.durationS, 0))}`;
	/** True while the drives step sits below the visible part of .steps. */
	let drivesBelow = false;
	let drivesStepEl: HTMLElement | undefined;
	/** Reports whether `node` lies below the fold of its scrolling .steps (its top 60 px count as hidden). */
	function watchBelow(node: HTMLElement) {
		const io = new IntersectionObserver(
			([e]) =>
				(drivesBelow =
					!e.isIntersecting && e.boundingClientRect.top >= (e.rootBounds?.bottom ?? 0)),
			{ root: node.closest('.steps'), rootMargin: '0px 0px -60px 0px' }
		);
		io.observe(node);
		return {
			destroy() {
				io.disconnect();
				drivesBelow = false;
			}
		};
	}
	// A new selection or range has new drives to show.
	let listedKey = '';
	$: {
		const key = `${$selectedDevices.map(deviceRefKey).join()}|${tStart.getTime()}|${tEnd.getTime()}`;
		if (listedKey && key !== listedKey) drivesOpen = true;
		listedKey = key;
	}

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
	/**
	 * The window on screen, for TripLinks (the pickers may have moved on since
	 * Load) and the drives step's line; range: Load Trip's, else a drive's.
	 */
	let loaded: (DeviceRef & { from: number; to: number; range: boolean }) | null = null;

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
	function fetchTrack(
		ref: DeviceRef,
		from: Date,
		to: Date,
		zoom: number,
		signal?: AbortSignal,
		bbox?: Rect
	): Promise<LodResult & { distanceKm: number | null }> {
		return fetchTrackWindow(ref.deviceId, ref.serverId, from, to, zoom, { signal, bbox });
	}

	// The loaded window as skeleton + fine inner windows via the shared LOD
	// loader (same machinery as /tripshare); this page only supplies its endpoint
	// + sink. Its fetches are the loaded trip's device, not the list's.
	const loader = new LodTrackLoader({
		layerConfig: data.layerConfig,
		fetchWindow: (from, to, zoom, signal, bbox) => {
			if (!loaded) return Promise.reject(new Error('No trip loaded'));
			// Between marked drives nothing is loaded: the track there is a drive not marked.
			return fetchTrack(loaded, from, to, zoom, signal, bbox).then((r) =>
				playWindows.length > 1 ? { ...r, positions: r.positions.filter((p) => inPlay(p.ts)) } : r
			);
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
				interpPos = trackPoint(positions, playheadTs);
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
	/** Framing margin, a share of the track's span on each side: the trip in its surroundings. */
	const FRAME_MARGIN = 0.2;
	/**
	 * Each load's track layers carry its number in their ids, so a new load is new
	 * layers: the old trip fades out as the new one fades in (DeckGLOverlay's fade).
	 */
	let tripN = 0;

	// ── Marked drives ─────────────────────────────────────────────────────────
	// A tap or a slide over the drive lists marks drives (driveMarks). The last
	// mark's device plays: its marked drives load as one track, in time order, and
	// Play crosses the stretches between them with the clock's gap skip
	// (playbackClock). Marked drives of other devices are drawn beside it whole,
	// each in its own fading layer, and the camera frames them all together. One
	// mark is a plain drive pick.
	interface Mark {
		key: string;
		ref: DeviceRef;
		d: Drive;
	}
	let marks: Mark[] = [];
	/** A slide is under way: its rows show marked even if they are the only ones. */
	let sliding = false;
	/** The marks as they stood when the slide began. */
	let slideBase: Mark[] | null = null;
	/** The marked drives on the loaded device, as windows in time order: what Play covers. One window: no marks. */
	let playWindows: { from: number; to: number }[] = [];
	const inPlay = (ts: number) => playWindows.some((w) => ts >= w.from && ts <= w.to);
	/** The loaded track's stretches between marked drives are not drawn as lines. */
	const crossesDrives = (a: Position, b: Position) =>
		playWindows.length > 1 &&
		playWindows.findIndex((w) => a.ts <= w.to) !== playWindows.findIndex((w) => b.ts <= w.to);
	/** The marked drives of other devices as drawn: their FIT_ZOOM tracks. */
	let extras: { key: string; pos: Position[] }[] = [];
	/** FIT_ZOOM tracks of marked drives, so a change of marks fetches only what is new. */
	const trackCache = new Map<string, Awaited<ReturnType<typeof fetchTrack>>>();
	const markKey = (ref: DeviceRef, d: Drive) => `${deviceRefKey(ref)}:${d.startedAt}`;
	$: markedKeys = new Set(marks.length > 1 || sliding ? marks.map((m) => m.key) : []);
	/** What the loaded track plays, as the marks that made it (null: a range, or a link). */
	let loadedSig: string | null = null;

	/** The marks that play: the last mark's device's, in time order. */
	function playMarks(list: Mark[]): Mark[] {
		const last = list[list.length - 1];
		if (!last) return [];
		const dev = deviceRefKey(last.ref);
		return list
			.filter((m) => deviceRefKey(m.ref) === dev)
			.sort((a, b) => a.d.startedAt - b.d.startedAt);
	}
	const sigOf = (list: Mark[]) =>
		playMarks(list)
			.map((m) => m.key)
			.join();

	/** One marked drive's FIT_ZOOM track (cached while it is marked). */
	async function markTrack(ref: DeviceRef, from: number, to: number, signal: AbortSignal) {
		const key = `${deviceRefKey(ref)}:${from}`;
		const hit = trackCache.get(key);
		if (hit) return hit;
		const r = await fetchTrack(ref, new Date(from), new Date(to), FIT_ZOOM, signal);
		if (marks.some((m) => m.key === key)) trackCache.set(key, r);
		return r;
	}

	/** The marked drives not on the playing device, fetched when not cached. */
	async function extraTracks(signal: AbortSignal) {
		const play = new Set(playMarks(marks).map((m) => m.key));
		for (const k of [...trackCache.keys()])
			if (!marks.some((m) => m.key === k)) trackCache.delete(k);
		return Promise.all(
			marks
				.filter((m) => !play.has(m.key))
				.map(async (m) => ({
					key: m.key,
					pos: (await markTrack(m.ref, m.d.startedAt, m.d.endedAt, signal)).positions
				}))
		);
	}

	/**
	 * The marks changed but the track on screen already plays them: the other
	 * devices' drives change, and the camera refits. (A change in what plays loads again.)
	 */
	let refitCtl: AbortController | null = null;
	async function refit() {
		refitCtl?.abort();
		const ctl = (refitCtl = new AbortController());
		const since = viewportManager?.userMoveCount;
		try {
			const ex = await extraTracks(ctl.signal);
			if (refitCtl !== ctl) return;
			extras = ex;
			if (viewportManager)
				frameTracks(viewportManager, [basePositions, ...ex.map((e) => e.pos)], FRAME_MARGIN, since);
		} catch (e) {
			if (e instanceof Error && e.name === 'AbortError') return;
			loadError = e instanceof Error ? e.message : String(e);
		}
	}

	/** Takes `next` as the marks: the last one is loaded (with the rest drawn and framed), or the camera refits. */
	function commitMarks(next: Mark[]) {
		marks = next;
		const last = next[next.length - 1];
		if (!last) return;
		if (sigOf(next) !== loadedSig) pickDrive(last.ref, last.d);
		else void refit();
	}

	/** A tap: a modifier key or several marks toggle the row; otherwise it is the plain pick of one drive. */
	function tapDrive(ref: DeviceRef, d: Drive, e: MouseEvent) {
		const m = { key: markKey(ref, d), ref, d };
		if (!(e.ctrlKey || e.metaKey || e.shiftKey || marks.length > 1)) {
			marks = [m];
			return pickDrive(ref, d);
		}
		commitMarks(applySweep(marks, [m], !marks.some((x) => x.key === m.key)));
	}

	function slideDrives(
		ref: DeviceRef | undefined,
		rows: (Drive & { device?: string })[],
		on: boolean,
		end: boolean
	) {
		const swept = rows.flatMap((d) => {
			const r = ref ?? $selectedDevices.find((x) => deviceRefKey(x) === d.device);
			return r ? [{ key: markKey(r, d), ref: r, d }] : [];
		});
		slideBase ??= marks;
		const next = applySweep(slideBase, swept, on);
		if (!end) {
			sliding = true;
			marks = next;
			return;
		}
		sliding = false;
		slideBase = null;
		commitMarks(next);
	}

	/** The lists' marks for the devices' rows: `ref` is the list's device, none for the merged list. */
	function marksFor(
		ref: DeviceRef | undefined,
		shown: Set<string>
	): DriveMarks<Drive & { device?: string }> {
		const refOf = (d: Drive & { device?: string }) =>
			ref ?? $selectedDevices.find((x) => deviceRefKey(x) === d.device);
		return {
			on: (d) => {
				const r = refOf(d);
				return !!r && shown.has(markKey(r, d));
			},
			tap: (d, e) => {
				const r = refOf(d);
				if (r) tapDrive(r, d, e);
			},
			slide: (rows, on, end) => slideDrives(ref, rows, on, end)
		};
	}

	/** The loaded drive's engine channels (/api/drives/series), windows joined; null: none or a range. */
	let engine: {
		t: number[];
		rpm: (number | null)[];
		ignition: (number | null)[];
		within: number;
	} | null = null;

	/**
	 * Fetches the engine series of each play window once per load. A sample speaks for
	 * the playhead within five median sample spacings: the pruned series is about 1 s
	 * apart (p99 6 s), so that bridges the odd missing fix, while a stop's long gap
	 * or the stretch between marked drives reads as no data. Never less than the RPM
	 * dial's hold, so that a shorter gap does not blink the dial.
	 */
	async function loadEngine(
		ref: DeviceRef,
		ws: { from: number; to: number }[],
		signal: AbortSignal
	) {
		const parts = await Promise.all(
			ws.map((w) => driveSeries({ ...ref, ...w }, signal).catch(() => null))
		);
		if (signal.aborted) return;
		const t = parts.flatMap((p) => p?.t ?? []) as number[];
		const rpm = parts.flatMap((p) => p?.rpm ?? p?.t?.map(() => null) ?? []);
		if (!rpm.some((v) => v !== null)) return;
		const gaps = t.slice(1).map((v, i) => v - t[i]);
		const median = gaps.sort((a, b) => a - b)[gaps.length >> 1] ?? 0;
		engine = {
			t,
			rpm,
			ignition: parts.flatMap((p) => p?.ignition ?? p?.t?.map(() => null) ?? []),
			within: Math.max(5 * median, RPM_HOLD_MS)
		};
	}

	let loadCtl: AbortController | null = null;
	/** Loads [from, to] of `ref`: Load Trip's TrackRange window (range), or a drive's. */
	async function loadAll(ref: DeviceRef, from: Date, to: Date, range: boolean) {
		loadCtl?.abort();
		refitCtl?.abort();
		const ctl = (loadCtl = new AbortController());
		if (range) marks = [];
		engine = null;
		// The framing is asked for now: a camera the user moves while the trip loads is kept.
		const since = viewportManager?.userMoveCount;
		loading = true;
		loadError = '';
		try {
			// Several marked drives of this device load window by window and play as one track.
			const ws = range
				? [{ from: from.getTime(), to: to.getTime() }]
				: marks.length > 1 &&
					  playMarks(marks).some((m) => deviceRefKey(m.ref) === deviceRefKey(ref))
					? playMarks(marks).map((m) => ({ from: m.d.startedAt, to: m.d.endedAt }))
					: [{ from: from.getTime(), to: to.getTime() }];
			const [wholes, coarses, ex] = await Promise.all([
				Promise.all(ws.map((w) => markTrack(ref, w.from, w.to, ctl.signal))),
				Promise.all(
					ws.map((w) => fetchTrack(ref, new Date(w.from), new Date(w.to), COARSE_ZOOM, ctl.signal))
				),
				extraTracks(ctl.signal)
			]);
			const whole = { positions: wholes.flatMap((w) => w.positions), detail: wholes[0].detail };
			// The odometer of the marked drives only: the stretches between them are not summed in.
			serverDistanceKm = coarses.some((c) => c.distanceKm === null)
				? null
				: coarses.reduce((a, c) => a + (c.distanceKm as number), 0);
			from = new Date(ws[0].from);
			to = new Date(ws[ws.length - 1].to);
			playWindows = ws;
			loadedSig = range || marks.length === 0 ? null : sigOf(marks);
			// The loaded window is the page's link: reopen, send, or open in route analysis.
			tripUrl.write({ device: deviceRefKey(ref), from: from.toISOString(), to: to.toISOString() });
			loaded = { ...ref, from: from.getTime(), to: to.getTime(), range };
			devicesOpen = false;
			// Low: the playback follows the list, so the list makes way for it. Not
			// while several drives are being marked.
			if (low && marks.length <= 1) drivesOpen = false;
			tripN++;
			if (!range) void loadEngine(ref, ws, ctl.signal);
			extras = ex;
			loader.seedOverview(whole.positions, whole.detail, from, to);
			const pos = whole.positions;
			currentIndex = 0;
			engaged = false;
			playheadTs = pos[0]?.ts ?? 0;
			clock.seek(playheadTs);
			interpPos = pos[0] ?? null;
			// Through the VM (the single camera authority) so the store/URL stay in sync.
			if (viewportManager && pos.length >= 2)
				frameTracks(viewportManager, [pos, ...ex.map((e) => e.pos)], FRAME_MARGIN, since);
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
		// The start device is the device step done; with none, the step is open.
		devicesOpen = get(selectedDevices).length === 0;
		if (link?.window) void loadAll(link.device, tStart, tEnd, false);
		return restoreSelection;
	});
	function firstDeviceKey(): string | null {
		const d = data.devices[0];
		return d ? deviceRefKey({ serverId: d.serverId, deviceId: d.id }) : null;
	}

	// Route analysis opens ONE trip, so a window holding several drives (a Pulse
	// "Replay the day" link) cannot hand over. Until the device's list covers the
	// window the count is unknown (null) and the segment is off, not guessed on.
	$: loadedDrives = loaded
		? drivesInWindow(feeds[deviceRefKey(loaded)], loaded.from, loaded.to)
		: null;

	/** A row of a device's drive list: its window, loaded as a link to it is. */
	const pickDrive = (ref: DeviceRef, d: Drive) =>
		void loadAll(ref, new Date(d.startedAt), new Date(d.endedAt), false);
	/** The drives step's line: what is loaded, and whose. */
	$: loadedText = loaded
		? `${
				loaded.range
					? `whole range ${dayLabel(new Date(loaded.from))} – ${dayLabel(new Date(loaded.to))}`
					: playWindows.length > 1
						? `${playWindows.length} drives ${whenLabel(loaded.from, isoLocal(new Date()))}–${clockAt(loaded.to)}`
						: `drive ${whenLabel(loaded.from, isoLocal(new Date()))}–${clockAt(loaded.to)}`
			} · ${nameOf(loaded)}`
		: '';

	function mapZoom(): number {
		return map?.getZoom() ?? 14;
	}

	// ── Playback state ────────────────────────────────────────────────────────
	// The playhead advance (speed ×, gap fast-forward, crossing signals) lives in
	// the shared PlaybackClock; this page mirrors its per-frame state into the
	// reactive vars the template binds to.
	let currentIndex = 0;
	/**
	 * Playback is under way: Play or a click on the track. Until then a loaded
	 * track draws whole at full strength; from then on the part ahead of the
	 * playhead dims. A load clears it.
	 */
	let engaged = false;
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
			interpPos = trackPoint(positions, ts);
			// Each crossed point is a genuine fix — lets the VM measure the input
			// rate (≈ source Hz × speedMult) and scale heading smoothing to match.
			if (followMode) for (let i = 0; i < crossed; i++) viewportManager?.noteInputFix();
			// The camera moves in the callback that moves the marker.
			if (followMode) viewportManager?.followNow();
			loader.maybeAdvance(ts, mapZoom(), clock.speedMult);
			coarseHold?.frame(followMode, clock, positions);
		},
		onEnd: () => {
			playing = false;
			coarseHold?.stop();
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
		interpPos = trackPoint(positions, playheadTs);
	}

	function startPlay() {
		if (positions.length < 2) return;
		clock.play(playheadTs);
		engaged = true;
		playing = clock.playing;
	}

	function stopPlay() {
		clock.pause();
		coarseHold?.stop();
		playing = false;
	}

	function togglePlay() {
		if (playing) stopPlay();
		else startPlay();
	}

	// ── Follow / 3D chase-cam ─────────────────────────────────────────────────
	// The ViewportManager owns the whole follow path (per-frame loop, heading
	// spring, gesture yield + 2 s auto-resume, double-click hard-disengage).
	// This page only hands it a target source: trackSample at the playhead, the
	// marker's own position.
	let followMode = false;
	let viewportManager: ViewportManager | null = null;
	let coarseHold: CoarseHold | null = null;

	function enableFollow() {
		followMode = true;
		viewportManager?.beginFollow(() => trackSample(positions, clock.playheadTs));
	}

	function disableFollow() {
		followMode = false;
		viewportManager?.endFollow();
	}

	onMount(() => escStopsFollow(() => followMode, disableFollow));

	$: viewportManager?.lookAhead(playing);

	// ── Reactive stats ────────────────────────────────────────────────────────
	$: currentPos = interpPos ?? positions[currentIndex] ?? null;
	$: gaugeSpeed = currentPos ? Math.round(currentPos.speed) : null;
	$: engineI = engine ? nearestIndex(engine.t, playheadTs, engine.within) : -1;
	$: gaugeRpm = engine && engineI >= 0 ? engine.rpm[engineI] : null;
	// Not sent stays null: unknown is not off (rpmDial).
	$: ignitionAt = engine && engineI >= 0 ? engine.ignition[engineI] : null;
	$: gaugeIgnition = ignitionAt === null ? null : ignitionAt === 1;
	$: gaugeTime = engine && engineI >= 0 ? engine.t[engineI] : null;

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
	$: pathSegments = buildTrackSegments(positions, maxSegLenDeg).filter(
		(sg) => !crossesDrives(positions[sg.idx], positions[sg.idx + 1])
	);
	/** One speed scale for the loaded drive and the other marked ones. */
	$: legendMax = Math.max(maxSpeed, ...extras.map((e) => maxSpeedOf(e.pos)));
	// The segment under the playhead, drawn even when the chord gate drops it.
	$: gatedCurrent =
		currentIndex + 1 < positions.length &&
		chordGated(positions[currentIndex], positions[currentIndex + 1], maxSegLenDeg) &&
		!crossesDrives(positions[currentIndex], positions[currentIndex + 1])
			? [trackSegment(positions, currentIndex)]
			: [];

	$: trailStart = Math.max(0, currentIndex - TRAIL_LEN);

	// Progress bar spans the loaded data extent (first..last fix), not the requested query
	// window — so the thumb sits on a real fix at both ends, with no dead zones when the
	// window is wider than the data (e.g. the device was off for part of it).
	$: barStartTs = positions.length ? positions[0].ts : tStart.getTime();
	$: barEndTs = positions.length ? positions[positions.length - 1].ts : tEnd.getTime();

	// isPast read live from currentIndex here (not baked into the segment), re-run
	// by the getColor updateTrigger without a rebuild. Ahead dims only once engaged.
	const routeProps = {
		getPath: (d: TrackSegment) => d.path,
		getColor: (d: TrackSegment) => {
			const [r, g, b] = turboColor(d.speed / legendMax);
			return !engaged || d.idx < currentIndex ? [r, g, b, 180] : [r, g, b, 50];
		},
		getWidth: 3,
		widthMinPixels: 2,
		widthMaxPixels: 24,
		capRounded: true,
		jointRounded: true
	};

	// The dark map's edge under the route: which of it is still ahead (trackLine.ts).
	// Read on each recolouring (the layers' updateTriggers).
	const aheadOfPlayhead = (d: TrackSegment) => engaged && d.idx >= currentIndex;

	$: deckLayerConfigs =
		positions.length < 2
			? []
			: [
					{
						id: `full-route-${tripN}`,
						type: 'PathLayer',
						darkEdge: aheadOfPlayhead,
						visible: true,
						props: { ...routeProps, data: pathSegments },
						updateTriggers: { getColor: [currentIndex, legendMax, engaged] }
					},
					{
						id: `current-segment-${tripN}`,
						type: 'PathLayer',
						darkEdge: aheadOfPlayhead,
						visible: gatedCurrent.length > 0,
						props: { ...routeProps, data: gatedCurrent },
						updateTriggers: { getColor: [currentIndex, legendMax, engaged] }
					},
					{
						id: `trail-${tripN}`,
						type: 'PathLayer',
						darkEdge: true,
						visible: true,
						props: {
							// By idx, not a plain slice: the chord gate drops segments, so array
							// position no longer equals the fix index trailStart/currentIndex are in.
							data: pathSegments.filter((s) => s.idx >= trailStart && s.idx < currentIndex),
							getPath: (d: TrackSegment) => d.path,
							getColor: (d: TrackSegment) => {
								const [r, g, b] = turboColor(d.speed / legendMax);
								return [r, g, b, 255];
							},
							getWidth: 5,
							widthMinPixels: 3,
							widthMaxPixels: 36,
							capRounded: true,
							jointRounded: true
						},
						updateTriggers: { getColor: [currentIndex, legendMax], data: [currentIndex] }
					},
					chevronConfig(`chevrons-${tripN}`, {
						data: pathSegments,
						positions,
						base: basePositions,
						behind: engaged ? currentIndex : null
					}),
					// The other marked drives, whole and at rest; each fades in and out on its own id.
					...extras.map((e) => ({
						id: `marked-${e.key}`,
						type: 'PathLayer',
						darkEdge: true,
						visible: true,
						props: { ...routeProps, data: buildTrackSegments(e.pos, maxSegLenDeg) },
						updateTriggers: { getColor: [legendMax] }
					})),
					...(currentPos
						? [
								{
									id: `current-pos-${tripN}`,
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
		coarseHold = new CoarseHold(m);
		viewportManager = new ViewportManager(m, initialViewState, {
			engageZoomMin: 15,
			onFollowDisengage: () => (followMode = false)
		});
		viewportManager.coveredLeft = (canvasLeft) =>
			sidebarCover(sidebarEl, panelOpen && !$isMobile, canvasLeft);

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
			coarseHold?.stop();
			coarseHold = null;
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
		if (layer?.id !== `full-route-${tripN}` && layer?.id !== `trail-${tripN}`) return;
		if (feature?.idx === undefined || !coordinate) return;

		const targetIdx = nearestEndpointIndex(positions, feature.idx as number, coordinate);
		if (targetIdx === null) return;
		engaged = true;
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

{#snippet playback()}
	<!-- The loaded drive and its playback: one fixed block above the menu. -->
	<!-- While a drive loads this is a shell of the loaded block's size (.sk, app.css). -->
	{#if panelOpen && (loading || (loaded && positions.length > 0))}
		<div class="trip">
			<TripLinks
				trip={loading ? undefined : (loaded ?? undefined)}
				routeAnalysis={!!loaded &&
					routeAnalysisLinked({
						range: loaded.range,
						playWindows: playWindows.length,
						drives: loadedDrives
					})}
			/>
		</div>
	{/if}
	{#if panelOpen && (loading || positions.length > 0)}
		<div class="dock" class:sk={loading}>
			{#if currentPos}
				<div class="pos-info">
					<div class="pos-time">{fmtDate(currentPos.ts)} {fmtTime(currentPos.ts)}</div>
					<div class="pos-speed">
						{currentPos.speed.toFixed(0)} <span class="unit">km/h</span>
					</div>
				</div>
			{:else}
				<div class="pos-info">
					<div class="pos-time">&nbsp;</div>
					<div class="pos-speed">0 <span class="unit">km/h</span></div>
				</div>
			{/if}

			<input
				type="range"
				min="0"
				max="1"
				step="0.0001"
				value={barEndTs > barStartTs ? (playheadTs - barStartTs) / (barEndTs - barStartTs) : 0}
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

			<div class="playback-row">
				<button class="play-btn" class:playing on:click={togglePlay} title="Play">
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
					title={followMode ? 'Stop following (Esc)' : 'Enable follow'}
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

			<div class="stats-row">
				<span class="stat"
					><span class="stat-val">{positions.length.toLocaleString()}</span> pts</span
				>
				<span class="stat"><span class="stat-val">{totalDistanceKm.toFixed(1)}</span> km</span>
				<span class="stat"><span class="stat-val">{avgSpeed.toFixed(0)}</span> avg km/h</span>
				{#if detail}<span class="stat detail-chip"><span class="stat-val">{detail}</span></span
					>{/if}
			</div>
			<!-- theme-lint: data colour (speed scale) -->
			<div
				class="legend-bar"
				style="background: linear-gradient(to right,
				rgb(48,18,59), rgb(49,151,223), rgb(89,231,121),
				rgb(248,197,38), rgb(237,60,15), rgb(122,4,3))"
			></div>
			<div class="legend-labels">
				<span>0</span><span>{legendMax.toFixed(0)} km/h</span>
			</div>

			<div class="gap-row">
				<label class="gap-toggle">
					<input type="checkbox" bind:checked={skipGaps} />
					<span>Skip data gaps (max 15s)</span>
				</label>
				<span class="progress-text">{currentIndex + 1} / {positions.length}</span>
			</div>
		</div>
	{/if}
{/snippet}

<MapShell {initialViewState} onmapready={setupMap}>
	{#snippet overlay(map)}
		{#if map}
			<DeckGLOverlay {map} layerConfigs={deckLayerConfigs} on:featureClick={onPathClick} />
		{/if}
		<VehicleGauges speed={gaugeSpeed} time={gaugeTime} rpm={gaugeRpm} ignition={gaugeIgnition} />
		{#if fupostaOpen}
			<FuturePositionStats replayPos={fupostaPos} on:hide={() => (fupostaOpen = false)} />
		{/if}
	{/snippet}

	<SidebarLayout {panelOpen} bind:el={sidebarEl} dock={low ? undefined : playback}>
		{#snippet header()}
			<div class="replay-header">
				<button
					class="panel-btn"
					class:active={panelOpen}
					on:click={() => {
						panelOpen = !panelOpen;
					}}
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
			<!-- The steps top to bottom in the one scrolling column, each folding to its
			     line once done; under them, out of the scroll, Load Trip and the playback. -->
			<div class="replay-panel">
				<div class="steps km-scroll">
					<DevicePanel
						devices={visibleDevices}
						serverNames={data.serverNames ?? {}}
						{prefs}
						{disabledCount}
						bind:t_start={tStart}
						bind:t_end={tEnd}
						onpick={pickDevice}
						bind:open={devicesOpen}
					/>
					{#if $selectedDevices.length || loaded}
						<div class="drives-step" class:ruled={!loaded} bind:this={drivesStepEl} use:watchBelow>
							{#if loaded}
								<FoldLine
									icon="route"
									open={drivesOpen}
									title={drivesOpen ? 'Fold the drives' : 'Pick another drive'}
									onclick={() => (drivesOpen = !drivesOpen)}>{loadedText}</FoldLine
								>
							{/if}
							<!-- Hidden, not unmounted: a fold keeps the lists' loaded pages. -->
							<div class="drives" hidden={!!loaded && !drivesOpen}>
								<!-- Load Trip loads the range as it stands, for one device. -->
								<div class="load">
									<button
										class="load-btn"
										on:click={() => single && loadAll(single, tStart, tEnd, true)}
										disabled={loading || !single}
									>
										{#if loading}Loading…{:else}Load Trip{/if}
									</button>
									{#if !single && $selectedDevices.length > 1}
										<div class="hint">Load Trip takes one device: pick one, or click a drive.</div>
									{/if}
									{#if loadError}
										<div class="error">{loadError}</div>
									{/if}
								</div>
								{#if $selectedDevices.length > 1}
									<div class="seg order" role="group" aria-label="Order of the drives">
										<button class:on={!byDevice} on:click={() => (byDevice = false)}>By time</button
										>
										<button class:on={byDevice} on:click={() => (byDevice = true)}>By device</button
										>
									</div>
									<div class="merged-host" hidden={byDevice}>
										<MergedDrives
											devices={$selectedDevices.map((r) => ({
												key: deviceRefKey(r),
												name: nameOf(r),
												color: deviceCss(r)
											}))}
											{feeds}
											isOpen={(d) =>
												!!loaded &&
												deviceRefKey(loaded) === d.device &&
												loaded.from === d.startedAt}
											onselect={(d) => {
												const ref = $selectedDevices.find((r) => deviceRefKey(r) === d.device);
												if (ref) pickDrive(ref, d);
											}}
											marks={marksFor(undefined, markedKeys)}
										/>
									</div>
								{/if}
								<!-- Mounted either way: the merged list reads these lists' pages. -->
								<div class="by-device" hidden={$selectedDevices.length > 1 && !byDevice}>
									{#each $selectedDevices as ref (deviceRefKey(ref))}
										{@const key = deviceRefKey(ref)}
										<DriveList
											device={key}
											name={$selectedDevices.length > 1 ? nameOf(ref) : null}
											range={{ from: tStart.getTime(), to: tEnd.getTime() }}
											open={loaded && deviceRefKey(loaded) === key ? loaded.from : null}
											onselect={(d) => pickDrive(ref, d)}
											marks={marksFor(ref, markedKeys)}
											onstate={(st) => (feeds = { ...feeds, [key]: st })}
										/>
									{/each}
								</div>
							</div>
						</div>
					{/if}
					{#if low}{@render playback()}{/if}
					{#if drivesBelow}
						<!-- The drives step is out of view below: its count stays here, a tap brings it in. -->
						<div class="peek">
							<FoldLine
								icon="route"
								open={false}
								title="Show the drives"
								onclick={() => drivesStepEl?.scrollIntoView({ block: 'start', behavior: 'smooth' })}
								>{peekText}</FoldLine
							>
						</div>
					{/if}
				</div>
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
		color: var(--km-text);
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
		color: var(--km-text-muted);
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
		color: var(--km-text);
	}
	.panel-btn.active {
		color: var(--km-accent);
	}
	.panel-btn .material-icons {
		font-size: 24px;
	}

	/* ── Panel: the steps scroll; the dock (SidebarLayout) stays under them ── */
	.replay-panel {
		display: flex;
		flex-direction: column;
		flex: 1 1 auto;
		min-height: 0;
	}
	.steps {
		flex: 1 1 auto;
		min-height: 0;
		overflow-y: auto;
		overscroll-behavior: contain;
	}
	.peek {
		position: sticky;
		bottom: 0;
		background: var(--km-surface-sunk);
	}
	.drives-step.ruled {
		border-top: 1px solid var(--km-border-field);
	}
	.drives,
	.by-device {
		display: flex;
		flex-direction: column;
		gap: 10px;
	}
	.drives {
		--drive-bleed: 16px; /* = the padding below */
		padding: 0 16px 10px;
	}
	.drives[hidden],
	.drives [hidden] {
		display: none;
	}
	.order {
		align-self: flex-start;
	}
	.order button {
		padding: 4px 10px;
	}
	.drives-step.ruled .drives {
		padding-top: 10px;
	}
	.trip {
		--trip-links-bleed: 16px;
		padding: 10px 16px 0;
	}
	.dock {
		padding: 10px 16px 6px;
	}
	.hint {
		font-size: 11px;
		color: var(--km-text-5);
		margin-bottom: 8px;
	}

	.load-btn {
		/* Edge to edge: out over .drives' side padding, square like the app's bars. */
		width: calc(100% + 2 * var(--drive-bleed));
		margin-left: calc(-1 * var(--drive-bleed));
		padding: 8px;
		background: var(--km-accent);
		color: var(--km-on-accent);
		border: none;
		border-radius: 0;
		cursor: pointer;
		font-size: 13px;
		font-weight: 600;
		margin-bottom: 8px;
		transition: background 0.15s;
	}
	.load-btn:hover:not(:disabled) {
		background: var(--km-accent-hover);
	}
	.load-btn:disabled {
		background: var(--km-bg);
		color: var(--km-text-faint-3);
		cursor: default;
	}

	.error {
		color: var(--km-danger);
		font-size: 11px;
		margin-bottom: 8px;
	}

	.stats-row {
		display: flex;
		gap: 6px;
		margin-top: 8px;
		font-size: 10px;
		color: var(--km-text-5);
	}
	.stat {
		flex: 1 1 0;
		background: var(--km-surface);
		border-radius: 4px;
		padding: 3px 2px;
		text-align: center;
		min-width: 0;
		white-space: nowrap;
	}
	.stat-val {
		display: block;
		font-size: 13px;
		font-weight: 700;
		color: var(--km-text);
	}
	.detail-chip .stat-val {
		font-size: 11px;
		color: var(--km-accent);
	}

	.pos-info {
		display: flex;
		justify-content: space-between;
		align-items: baseline;
		margin-bottom: 8px;
	}
	.pos-time {
		font-size: 11px;
		color: var(--km-text-5);
	}
	.pos-speed {
		font-size: 20px;
		font-weight: 700;
		color: var(--km-text);
	}
	.unit {
		font-size: 11px;
		font-weight: 400;
		color: var(--km-text-faint);
	}

	.slider {
		display: block;
		width: 100%;
		margin: 0 0 6px;
		accent-color: var(--km-accent);
	}

	.playback-row {
		display: flex;
		align-items: center;
		gap: 6px;
		margin-bottom: 8px;
	}
	.play-btn {
		background: var(--km-surface);
		border: 1px solid var(--km-border);
		border-radius: 4px;
		color: var(--km-text);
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
		background: var(--km-bg);
	}
	.play-btn.playing,
	.play-btn.active {
		background: var(--km-accent);
		border-color: var(--km-accent);
		color: var(--km-on-accent-soft);
	}

	.speed-group {
		display: flex;
		align-items: center;
		gap: 6px;
		margin-left: auto;
	}
	.speed-label {
		font-size: 11px;
		color: var(--km-text);
		min-width: 32px;
		text-align: right;
	}
	.speed-slider {
		width: 90px;
		accent-color: var(--km-accent);
		cursor: pointer;
	}

	.gap-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}
	.progress-text {
		font-size: 10px;
		color: var(--km-text-faint-4);
	}

	.gap-toggle {
		display: flex;
		align-items: center;
		gap: 6px;
		font-size: 11px;
		color: var(--km-text-faint-4);
		cursor: pointer;
		user-select: none;
	}

	.gap-toggle input {
		cursor: pointer;
	}

	.legend-bar {
		margin-top: 8px;
		height: 5px;
		border-radius: 3px;
		width: 100%;
	}
	.legend-labels {
		display: flex;
		justify-content: space-between;
		font-size: 10px;
		color: var(--km-text-faint);
		margin-top: 1px;
	}

	:global(.maplibregl-canvas) {
		outline: none;
	}
</style>
