<!-- Token-gated PUBLIC track view — "KalaMaps light": a lean, standalone,
     chromeless viewer (no SidebarLayout / BottomMenu / DatePanel) that consumes
     the SAME engine as /map and /trip-replay: ViewportManager (camera + follow +
     two-tier disengage), LodTrackLoader (overview + fine inner windows,
     server-thinned — a 2-year share window stays bounded), PlaybackClock (play
     mode) and trackMotion (the place at the playhead). Three playhead modes on
     one timeline: LIVE (scrubTs null, WS-fed), scrub (drag the playhead), play
     (clock-driven).
     A live WebSocket (?token=…) tops up the latest fix; an always-on poll
     retries a failed track load and re-syncs the live edge from the DB (the WS
     only streams from "now" on — the DB heals load-time and outage gaps). -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { escStopsFollow } from '$lib/utils/follow/escStopsFollow';
	import { showBackLink } from './backLink';
	import * as maplibregl from 'maplibre-gl';
	import { page } from '$app/state';
	import { invalidateAll } from '$app/navigation';
	import MapShell from '$lib/components/map/MapShell.svelte';
	import { mountPlaceLabels } from '$lib/utils/placeLabels';
	import DeckGLOverlay from '$lib/components/map/DeckGLOverlay.svelte';
	import VehicleGauges from '$lib/components/map/VehicleGauges.svelte';
	import { speedColorKmh } from '$lib/utils/colormap';
	import { topSpeed } from '$lib/utils/driveSummary';
	import LegendBar from '$lib/components/map/LegendBar.svelte';
	import { ViewportManager } from '$lib/utils/viewport/ViewportManager';
	import { ViewportPriority } from '$lib/types/mapbox';
	import { CoarseHold } from '$lib/utils/follow/coarseHold';
	import { trackPoint, trackSample } from '$lib/utils/follow/trackMotion';
	import { PlaybackClock } from '$lib/utils/follow/playbackClock';
	import { onceBoth } from '$lib/utils/follow/onceBoth';
	import { LodTrackLoader, type TrackPoint } from '$lib/utils/follow/trackLod';
	import {
		buildTrackSegments,
		clickedFixTs,
		headSegment,
		nearestTsIndex
	} from '$lib/utils/follow/pathClick';
	import { followPoint } from '$lib/stores/shared';
	import { chevronConfig } from '$lib/utils/chevronLayer';
	import { segmentProps } from '$lib/utils/trackLine';
	import { createBurstDebounce } from '$lib/utils/follow/refineScheduler';
	import { KNOTS_TO_KMH } from '$lib/shared/units';
	import { driveGoesOn } from '$lib/shared/trips';
	import { ageText, arrivalText, shareTime } from '$lib/share/labels';
	import type { KnownPosition } from '$lib/shared/shareRules';
	import { stamp } from '$lib/utils/dateLabels';
	import { knownHeights } from '$lib/shared/height';
	import { noticeClear } from '$lib/notices/place';
	import Banner from '$lib/notices/Banner.svelte';
	import { clearNotice, raiseNotice } from '$lib/notices/store';
	import type { PageData } from './$types';

	// Only rendered once the share is open (see +page.svelte).
	let { data }: { data: Extract<PageData, { locked: false }> } = $props();

	// The tab and a chat's preview of the link; `name` is there only if the link shows it.
	const preview = $derived({
		title: data.name ? `${data.name} on KalaMaps` : 'Shared on KalaMaps',
		text: data.name && data.live ? 'Live position on the map.' : 'A shared position on the map.'
	});

	// One fix on the track. Speed is km/h (the /track endpoint already converts;
	// live WS frames are Traccar-native knots and get converted on ingest below).
	type Pos = TrackPoint;

	const POLL_MS = 15_000;
	const WS_RETRY_MS = 5_000;
	const AHEAD_MS = 30_000;
	// A browser clock running ahead must not reload the page over and over.
	const END_RECHECK_MS = 15_000;
	const LIVE_AGE_MS = 60_000; // a fix younger than this reads as "live"
	// Whether the camera takes itself to the device on load is a SEPARATE question from
	// whether the badge says "live", and needs a looser threshold: a device reporting
	// every few minutes is plainly on a trip, but fails the 60 s test and would be left
	// staring at the overview. Only a genuinely cold link keeps the whole-track view.
	const FOLLOW_ON_LOAD_AGE_MS = 10 * 60_000;
	const PLAY_SPEEDS = [1, 10, 60]; // playback speed cycle (the ×-chip)
	// Play engages the camera, but only after showing the whole trip first: fit the
	// track, hold it while the marker starts moving, then drop onto the playhead.
	// Engaging straight away teleports the viewer into a close-up before they have
	// seen the shape they are being shown around.
	const PLAY_INTRO_MS = 2_000;
	// Follow zoom for playback. The configured engage floor (15) is the LIVE value —
	// at 10× and highway pace the ground crosses a phone viewport in a couple of
	// seconds, which is a smear. One zoom level per doubling of the multiplier keeps
	// the on-screen ground speed roughly constant across the ×-chip: 1×→15, 10×→11.7,
	// 60×→9.1.
	const PLAY_ZOOM_AT_1X = 15;
	const PLAY_ZOOM_FLOOR = 9;
	// A follow camera this close to the play zoom is still the page's, not the viewer's.
	const PLAY_ZOOM_SLACK = 0.25;
	const playZoom = (speed: number) => Math.max(PLAY_ZOOM_FLOOR, PLAY_ZOOM_AT_1X - Math.log2(speed));

	// Always present for this route (/tripshare/[token]); `?? ''` only satisfies the
	// string|undefined param type — an empty token simply fails validation upstream.
	const shareToken = page.params.token ?? '';

	let map: maplibregl.Map | null = null;
	let viewportManager: ViewportManager | null = null;
	let coarseHold: CoarseHold | null = null;
	let positions = $state.raw<Pos[]>([]);
	// The overview skeleton — stable across viewport/playhead patch merges (only an
	// overview load, live append, or tail sync replaces it). Trip-level summaries
	// derive from this, not `positions`, so a viewport refine landing every ~1.5 s
	// during playback does not re-run O(N) haversine/scans over the whole track.
	let basePositions = $state.raw<Pos[]>([]);
	// Trip distance (km) from the server's odometer delta over the whole share window —
	// zoom-independent, unlike a haversine sum over the LOD-thinned points. null until the
	// first /track response, or when the window carries no odometer (→ point-sum fallback).
	let serverDistanceKm = $state<number | null>(null);
	// Top speed (km/h) over the whole share window at full detail, from the same response.
	let serverMaxKmh = $state<number | null>(null);
	// The link's last known position, sent only while its window has no fix.
	let sentLast = $state.raw<KnownPosition | null>(null);
	// Red "No data available" ONLY when there is nothing to show — a transient
	// refresh failure while a track is on screen must not drop or flag it.
	let failed = $state(false);
	// True from page open until the FIRST /track fetch settles (ok or fail); drives
	// the centred "Loading…" state so the user sees activity before any data arrives.
	let loading = $state(true);
	const missing = $derived(
		failed
			? 'No data available'
			: !loading && !data.live && positions.length === 0
				? 'No positions to show'
				: null
	);
	$effect(() => {
		if (!missing) return;
		raiseNotice({ id: 'share-track', severity: 'hint', message: missing });
		return () => clearNotice('share-track');
	});
	let now = $state(Date.now()); // ticking clock so the "age" label stays fresh
	// The way to the sharer's destination, when the link shows it (track?ahead=1).
	let ahead = $state.raw<{ arrivesAt: number | null; line: [number, number][] } | null>(null);

	// Height/elevation + speed graph — off by default, shown on toggle.
	let showGraph = $state(false);
	// Follow: when on, the camera chases the current playhead point (LIVE, scrub
	// or play). Engaged by the LIVE button; a casual pan/zoom only YIELDS it
	// (auto-resume after 2 s, in the ViewportManager); a double-click disengages
	// it permanently — the same two-tier rule as /map.
	let followMode = $state(false);
	// Sticky: true once the camera has LEFT the start overview — either the viewer
	// panned/zoomed/rotated (VM gesture callback) OR a follow session engaged and drove
	// it onto the playhead/live edge. Play consults it: the whole-trip overview intro
	// must only re-fit a camera still sitting ON that overview, never one already
	// repositioned (else pause → defollow → play would zoom back out).
	let cameraMoved = false;

	// Timeline scrubbing. scrubTs === null → LIVE (follow the latest fix); a number
	// pins the marker/gauge to the nearest fix at/under that time. `dragging` gates
	// pointermove so only an active drag scrubs. Play mode drives scrubTs from the
	// shared PlaybackClock (same machinery as /trip-replay).
	let scrubTs = $state<number | null>(null);
	let dragging = $state(false);
	let playing = $state(false);
	let speedMult = $state(10);
	let timelineEl = $state<HTMLDivElement | null>(null);
	let btnsEl = $state<HTMLDivElement | null>(null);

	// Refs for offsetting the map controls clear of this page's bars (scoped here).
	let topbarEl: HTMLDivElement;
	let playbarEl = $state<HTMLDivElement | null>(null);
	// $state so the offset effect below re-runs once the map container exists.
	let mapEl = $state<HTMLDivElement | null>(null);

	// Track endpoint is a child of this page's own path — no need to thread the
	// token through: /tripshare/<token> -> /tripshare/<token>/track.
	const trackUrl = (): string =>
		`${(typeof location !== 'undefined' ? location.pathname : '').replace(/\/+$/, '')}/track`;

	// ── Derived data ──────────────────────────────────────────────────────────
	const latest = $derived(positions.length ? positions[positions.length - 1] : null);
	// Top speed: the server's full-detail figure, or a faster point of the base (a live
	// fix can be newer than the archive). A reduce, not `Math.max(...spread)`: the
	// spread stack-overflows on a large array.
	const maxSpeed = $derived(
		data.speed ? basePositions.reduce((m, p) => Math.max(m, p.speed), serverMaxKmh ?? 0) : 0
	);

	// Gone with the first fix of the window.
	const lastKnown = $derived(positions.length ? null : sentLast);

	// ── Timeline ↔ position ─────────────────────────────────────────────────────
	// Domain = the fix time-range [first fix … latest fix]; the latest fix is the
	// "live" point at the far right. Each new WS fix pushes `domainEnd` out, so a
	// live playhead stays pinned right while a scrubbed one keeps its absolute time.
	const domainStart = $derived(
		positions.length ? positions[0].ts : new Date(data.viewFrom).getTime()
	);
	const domainEnd = $derived(latest ? latest.ts : now);

	// Nearest fix to the scrub time; LIVE → the last fix.
	const selectedIndex = $derived.by(() => {
		if (scrubTs === null) return positions.length - 1;
		return nearestTsIndex(positions, scrubTs);
	});
	const selectedPos = $derived.by(() => {
		if (positions.length === 0) return null;
		if (scrubTs === null) return latest; // LIVE → the last fix
		// Interpolated, and by the follow camera's own module, so the two agree.
		return trackPoint(positions, scrubTs);
	});
	const isScrubbing = $derived(scrubTs !== null);
	const playheadFrac = $derived.by(() => {
		if (positions.length === 0 || scrubTs === null) return 1;
		const span = Math.max(1, domainEnd - domainStart);
		return Math.min(1, Math.max(0, (scrubTs - domainStart) / span));
	});

	// Gauge follows the scrubbed fix while scrubbing, else the latest fix.
	const gaugeSpeed = $derived(data.speed && selectedPos ? Math.round(selectedPos.speed) : null);

	const ageMs = $derived(latest ? Math.max(0, now - latest.ts) : null);
	const isLive = $derived(ageMs !== null && ageMs < LIVE_AGE_MS);
	const recentlyActive = $derived(ageMs !== null && ageMs < FOLLOW_ON_LOAD_AGE_MS);
	// A boolean of its own: the layers are rebuilt when it turns, not with every tick of `now`.
	const underWay = $derived(data.live && driveGoesOn(positions, now));
	const ageLabel = $derived(
		lastKnown
			? ageText(Math.max(0, now - lastKnown.ts))
			: ageMs === null
				? ''
				: isLive
					? 'live'
					: ageText(ageMs)
	);

	// Trip summary over the stable base — a mid-track viewport patch must not re-run
	// this O(N) haversine loop. The base carries the trip's true first/last fix
	// (queryLodTrack's endpoint anchors), so the duration and extent are exact.
	const stats = $derived.by(() => {
		if (basePositions.length === 0) return null;
		let dist = 0;
		let sumSpeed = 0;
		for (let i = 0; i < basePositions.length; i++) {
			const p = basePositions[i];
			sumSpeed += p.speed;
			if (i > 0) dist += haversineKm(basePositions[i - 1], p);
		}
		const durationMs = basePositions[basePositions.length - 1].ts - basePositions[0].ts;
		const distanceKm = serverDistanceKm ?? dist;
		const durationH = durationMs / 3_600_000;
		return {
			// Prefer the odometer figure; the haversine `dist` is the fallback when the
			// window has no odometer (older data), and it is a zoom-dependent underestimate.
			distanceKm,
			durationMs,
			// Odometer distance over trip duration — LOD-independent and stable. The
			// point-speed mean is a density-biased fallback when the odometer is absent.
			avgSpeed:
				serverDistanceKm != null && durationH > 0
					? serverDistanceKm / durationH
					: sumSpeed / basePositions.length
		};
	});

	const windowLabel = $derived(
		data.live
			? data.endsAt === null
				? 'live'
				: `live, ends ${shareTime(data.endsAt, now)}`
			: `${stamp(new Date(data.viewFrom).getTime())} – ${stamp(new Date(data.viewTo!).getTime())}`
	);
	const aheadLabel = $derived(ahead ? arrivalText(ahead.arrivesAt, now) : '');

	// ── Deck.GL layers (same speed→turbo colouring as trip-replay) ─────────────
	// Each segment carries `idx` (its start-fix back-reference) for click-to-scrub.
	// maxSegLenDeg is the chord gate (see buildTrackSegments), set on camera settle.
	let maxSegLenDeg = $state(Infinity);
	const pathSegments = $derived(buildTrackSegments(positions, maxSegLenDeg));

	// Following the newest fix, the marker is drawn at the camera's own point, behind
	// it (followPoint), and the line ends there.
	const followedAt = $derived(followMode && scrubTs === null ? $followPoint : null);
	// The last fix the marker has passed; -1 while the line is whole.
	const passedIndex = $derived.by(() => {
		if (!followedAt) return -1;
		const i = nearestTsIndex(positions, followedAt.passedTs);
		// Not the one after it: a thinned track need not hold that very fix.
		return i > 0 && positions[i].ts > followedAt.passedTs ? i - 1 : i;
	});
	const drawnSegments = $derived(
		passedIndex < 0 ? pathSegments : pathSegments.filter((s) => s.idx < passedIndex)
	);
	const headSegments = $derived(
		passedIndex < 0 ? [] : headSegment(positions, passedIndex, followedAt)
	);
	const markerPos = $derived(
		followedAt && selectedPos
			? { ...selectedPos, lat: followedAt.lat, lng: followedAt.lng }
			: selectedPos
	);
	const trackProps = $derived(
		segmentProps(
			// Without speed the line is one colour: the other would tell it.
			(d) => (data.speed ? speedColorKmh(d.speed, 220) : [10, 132, 255, 220]),
			4,
			3,
			28
		)
	);

	/** Click a route segment → move the playhead to its nearest endpoint (the
	 *  map-side twin of tapping the graph). Shared resolver with /trip-replay. */
	function onPathClick(e: CustomEvent): void {
		const targetTs = clickedFixTs(positions, e.detail, ['track']);
		if (targetTs === null) return;
		scrubTs = targetTs;
		ensureDetail(targetTs);
		// Mid-playback: continue from the clicked spot, like a timeline drop.
		if (playing) clock.seek(targetTs);
	}

	const deckLayerConfigs = $derived(
		positions.length === 0
			? lastKnown
				? [
						{
							id: 'last-known',
							type: 'ScatterplotLayer',
							visible: true,
							pickable: false,
							props: {
								data: [lastKnown],
								getPosition: (d: KnownPosition) => [d.lng, d.lat],
								getRadius: 8,
								getFillColor: [142, 142, 147, 255],
								getLineColor: [255, 255, 255, 255],
								stroked: true,
								lineWidthMinPixels: 3,
								radiusMinPixels: 8,
								radiusMaxPixels: 16
							}
						}
					]
				: []
			: [
					{
						id: 'track',
						type: 'PathLayer',
						darkEdge: true,
						visible: true,
						pickable: true, // click-to-scrub (onPathClick); overlay widens the pick radius
						props: { data: drawnSegments, ...trackProps },
						updateTriggers: { getColor: [positions.length] }
					},
					// Always listed, empty without a head: a layer that leaves the list fades out.
					{
						id: 'track-head',
						type: 'PathLayer',
						darkEdge: true,
						edgeButt: true,
						visible: true,
						pickable: false,
						props: { data: headSegments, ...trackProps }
					},
					...(ahead && ahead.line.length > 1
						? [
								{
									id: 'ahead',
									type: 'PathLayer',
									visible: true,
									pickable: false,
									props: {
										data: [ahead.line],
										getPath: (d: [number, number][]) => d,
										getColor: [10, 132, 255, 110],
										getWidth: 6,
										widthMinPixels: 5,
										widthMaxPixels: 12,
										capRounded: true,
										jointRounded: true
									}
								},
								{
									id: 'destination',
									type: 'ScatterplotLayer',
									visible: true,
									pickable: false,
									props: {
										data: [ahead.line[ahead.line.length - 1]],
										getPosition: (d: [number, number]) => d,
										getRadius: 7,
										getFillColor: [10, 132, 255, 255],
										getLineColor: [255, 255, 255, 255],
										stroked: true,
										lineWidthMinPixels: 3,
										radiusMinPixels: 7,
										radiusMaxPixels: 10
									}
								}
							]
						: []),
					chevronConfig('track-chevrons', {
						data: drawnSegments,
						positions,
						base: basePositions,
						ends: underWay ? 'start' : true
					}),
					...(markerPos
						? [
								{
									id: 'marker',
									type: 'ScatterplotLayer',
									visible: true,
									pickable: false,
									props: {
										data: [markerPos],
										getPosition: (d: Pos) => [d.lng, d.lat],
										getRadius: 8,
										getFillColor: [255, 255, 255, 255],
										// Amber while scrubbing a past fix; blue when tracking live.
										getLineColor: isScrubbing ? [255, 159, 10, 235] : [10, 132, 255, 235],
										stroked: true,
										lineWidthMinPixels: 2,
										radiusMinPixels: 6,
										radiusMaxPixels: 16
									},
									updateTriggers: {
										getPosition: [markerPos.lat, markerPos.lng],
										getLineColor: [isScrubbing]
									}
								}
							]
						: [])
				]
	);

	// ── Elevation + speed graph ──────────────────────────────────────────────────
	// A whole-trip profile, so it reads the stable base (not `positions`): a
	// viewport patch adds sub-pixel mid-track detail the graph can't show anyway, and
	// re-running its haversine on every patch is the playback hitch. Split so panning
	// (which only moves the zoom window) never re-runs the per-point haversine:
	// `graphBase` = cumulative distance + full x-domain, recomputed only when the base
	// changes; `graphData` = the WINDOWED polylines + axis range, recomputed on zoom/pan.
	//
	// The zoom window is held in DISPLAYED-x units — cumulative km when the track has
	// real distance, else point index. null = auto full range, so an un-zoomed graph
	// keeps following live growth as new fixes arrive.
	let zoomLo = $state<number | null>(null);
	let zoomHi = $state<number | null>(null);
	const isGraphZoomed = $derived(zoomLo !== null || zoomHi !== null);

	const graphBase = $derived.by(() => {
		const n = basePositions.length;
		if (n < 2) return null;
		const xs = new Array<number>(n);
		let cum = 0;
		for (let i = 0; i < n; i++) {
			if (i > 0) cum += haversineKm(basePositions[i - 1], basePositions[i]);
			xs[i] = cum;
		}
		const totalKm = cum;
		const alts = knownHeights(basePositions.map((p) => p.alt));
		const useDist = totalKm > 0.05; // ~stationary track → index the x-axis instead
		return { n, xs, alts, totalKm, useDist, domainMax: useDist ? totalKm : n - 1 };
	});

	// Fixed 320×120 viewBox; the panel stretches it to width via preserveAspectRatio.
	const GRAPH_W = 320;
	const GRAPH_H = 120;
	const GRAPH_PADX = 6;
	const GRAPH_PADY = 10;
	const graphData = $derived.by(() => {
		const base = graphBase;
		if (!base) return null;
		const { n, xs, alts, totalKm, useDist, domainMax } = base;
		const dxOf = (i: number) => (useDist ? xs[i] : i);
		// Effective visible window, clamped to the domain with a floored minimum span
		// (caps zoom at ~200×) so it can never invert or collapse to a point.
		const minSpan = Math.max(domainMax * 0.005, useDist ? 0.01 : 1);
		let dxLo = zoomLo ?? 0;
		let dxHi = zoomHi ?? domainMax;
		dxLo = Math.max(0, Math.min(dxLo, domainMax - minSpan));
		dxHi = Math.max(dxLo + minSpan, Math.min(dxHi, domainMax));
		const dxSpan = dxHi - dxLo;
		// First/last point inside the window; pad one either side so the lines enter
		// and leave the plot edges instead of stopping short.
		let first = -1;
		let last = -1;
		for (let i = 0; i < n; i++) {
			const dx = dxOf(i);
			if (dx >= dxLo && dx <= dxHi) {
				if (first < 0) first = i;
				last = i;
			}
		}
		if (first < 0) {
			first = 0;
			last = n - 1;
		}
		const iLo = Math.max(0, first - 1);
		const iHi = Math.min(n - 1, last + 1);
		// y-range fits the rendered slice, so zooming a flat stretch still fills height.
		let minAlt = Infinity;
		let maxAlt = -Infinity;
		let maxSp = 0;
		for (let i = iLo; i <= iHi; i++) {
			const a = alts[i];
			if (a !== null && a < minAlt) minAlt = a;
			if (a !== null && a > maxAlt) maxAlt = a;
			if (basePositions[i].speed > maxSp) maxSp = basePositions[i].speed;
		}
		if (!Number.isFinite(minAlt)) {
			minAlt = 0;
			maxAlt = 0;
		}
		const spTop = Math.max(1, maxSp);
		const altSpan = Math.max(1, maxAlt - minAlt);
		const plotW = GRAPH_W - 2 * GRAPH_PADX;
		const plotH = GRAPH_H - 2 * GRAPH_PADY;
		const xAt = (i: number) => GRAPH_PADX + ((dxOf(i) - dxLo) / dxSpan) * plotW;
		const yAlt = (v: number) => GRAPH_PADY + (1 - (v - minAlt) / altSpan) * plotH;
		const ySp = (v: number) => GRAPH_PADY + (1 - v / spTop) * plotH;
		let altLine = '';
		let spLine = '';
		for (let i = iLo; i <= iHi; i++) {
			const sep = i > iLo ? ' ' : '';
			const a = alts[i];
			if (a !== null) altLine += ` ${xAt(i).toFixed(1)},${yAlt(a).toFixed(1)}`;
			spLine += `${sep}${xAt(i).toFixed(1)},${ySp(basePositions[i].speed).toFixed(1)}`;
		}
		return {
			W: GRAPH_W,
			H: GRAPH_H,
			padX: GRAPH_PADX,
			plotW,
			altLine,
			spLine,
			minAlt,
			maxAlt,
			maxSp: spTop,
			totalKm,
			useDist,
			domainMax,
			dxLo,
			dxHi,
			iLo,
			iHi,
			dxOf,
			xAt
		};
	});

	// Vertical cursor on the graph, tied to the timeline's selected fix — shown only
	// while that fix falls inside the current zoom window.
	const graphCursorX = $derived.by(() => {
		const gd = graphData;
		if (!gd || !selectedPos) return null;
		// The graph is indexed by the base, which `positions` differs from once patches merge.
		const i = nearestTsIndex(basePositions, selectedPos.ts);
		if (i < gd.iLo || i > gd.iHi) return null;
		const dx = gd.dxOf(i);
		if (dx < gd.dxLo - 1e-9 || dx > gd.dxHi + 1e-9) return null;
		return gd.xAt(i);
	});

	// ── Graph zoom / pan / tap-to-jump ───────────────────────────────────────────
	// Pointer-event driven so one code path covers mouse + touch: two active pointers
	// = pinch-zoom, one moved pointer (when zoomed) = pan, a stationary tap = jump.
	let gpEl = $state<HTMLDivElement | null>(null);
	const gPointers = new Map<number, number>(); // pointerId → clientX
	let gPanLast = 0; // last clientX while panning
	let gPinchLast = 0; // last two-pointer x-distance (px)
	let gDownX = 0;
	let gDownY = 0;
	let gDownT = 0;
	let gMoved = false;
	let gLastTapT = 0; // for double-tap → reset detection
	const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

	// clientX over the plot → position in DISPLAYED-x (km/index) space, honouring the
	// viewBox padding so the mapping matches what's drawn.
	function graphDxAtClientX(clientX: number): number | null {
		const gd = graphData;
		if (!gd || !gpEl) return null;
		const rect = gpEl.getBoundingClientRect();
		const frac = clamp01((clientX - rect.left) / Math.max(1, rect.width));
		const plotFrac = clamp01((frac * gd.W - gd.padX) / gd.plotW);
		return gd.dxLo + plotFrac * (gd.dxHi - gd.dxLo);
	}
	function graphPlotFrac(clientX: number): number {
		const gd = graphData;
		if (!gd || !gpEl) return 0;
		const rect = gpEl.getBoundingClientRect();
		const frac = clamp01((clientX - rect.left) / Math.max(1, rect.width));
		return clamp01((frac * gd.W - gd.padX) / gd.plotW);
	}

	// Commit a window [lo, hi], clamped to the domain; a window ≈ the full domain
	// clears the zoom (back to auto/live-following).
	function setGraphWindow(lo: number, hi: number): void {
		const gd = graphData;
		if (!gd) return;
		const span = Math.min(hi - lo, gd.domainMax);
		if (lo < 0) lo = 0;
		hi = lo + span;
		if (hi > gd.domainMax) {
			hi = gd.domainMax;
			lo = hi - span;
		}
		lo = Math.max(0, lo);
		if (hi - lo >= gd.domainMax - 1e-6) {
			zoomLo = null;
			zoomHi = null;
		} else {
			zoomLo = lo;
			zoomHi = hi;
		}
	}

	// Scale the window span by `factor` around the data point under `pivotClientX`.
	function zoomGraph(pivotClientX: number, factor: number): void {
		const gd = graphData;
		if (!gd) return;
		const pivotDx = graphDxAtClientX(pivotClientX);
		if (pivotDx === null) return;
		const pivotFrac = graphPlotFrac(pivotClientX);
		const minSpan = Math.max(gd.domainMax * 0.005, gd.useDist ? 0.01 : 1);
		const span = Math.min(gd.domainMax, Math.max(minSpan, (gd.dxHi - gd.dxLo) * factor));
		const lo = pivotDx - pivotFrac * span;
		setGraphWindow(lo, lo + span);
	}

	function panGraph(deltaPx: number): void {
		const gd = graphData;
		if (!gd || !gpEl) return;
		const rect = gpEl.getBoundingClientRect();
		const pxPerDx = ((gd.plotW / gd.W) * rect.width) / (gd.dxHi - gd.dxLo);
		const ddx = -deltaPx / Math.max(1e-6, pxPerDx);
		setGraphWindow(gd.dxLo + ddx, gd.dxHi + ddx);
	}

	function resetGraphZoom(): void {
		zoomLo = null;
		zoomHi = null;
	}

	// Tap/click on the graph → nearest fix within the window → scrub the timeline
	// (drives selectedPos + the on-map marker/gauge) AND recentre the map on it.
	function jumpToGraphX(clientX: number): void {
		const gd = graphData;
		const targetDx = graphDxAtClientX(clientX);
		if (!gd || targetDx === null) return;
		let best = gd.iLo;
		let bestD = Infinity;
		for (let i = gd.iLo; i <= gd.iHi; i++) {
			const d = Math.abs(gd.dxOf(i) - targetDx);
			if (d < bestD) {
				bestD = d;
				best = i;
			}
		}
		const p = basePositions[best];
		if (!p) return;
		scrubTs = p.ts;
		ensureDetail(p.ts);
		// Mid-playback the clock rewrites scrubTs every frame — seek it so playback
		// continues from the tap instead of snapping straight back to the playhead (the
		// map-side twin, onPathClick, does the same).
		if (playing) clock.seek(p.ts);
		// Recentre only when no follow loop will: while following, the camera already
		// tracks the (re-seeked) playhead, and a manual easeTo would just fight it.
		if (map && !followMode) {
			// eslint-disable-next-line no-restricted-syntax -- chromeless view, no ViewportManager (see file header)
			map.easeTo({ center: [p.lng, p.lat], duration: 600 });
		}
	}

	function graphPointerDown(e: PointerEvent): void {
		if (!graphData) return;
		// Same as the timeline: this panel is inside the map container, so let the event
		// bubble and MapLibre pans the map underneath while you drag/pinch the graph.
		e.stopPropagation();
		gpEl?.setPointerCapture?.(e.pointerId);
		gPointers.set(e.pointerId, e.clientX);
		gDownX = e.clientX;
		gDownY = e.clientY;
		gDownT = performance.now();
		gMoved = false;
		if (gPointers.size === 2) {
			const [a, b] = [...gPointers.values()];
			gPinchLast = Math.abs(a - b);
		} else {
			gPanLast = e.clientX;
		}
	}

	function graphPointerMove(e: PointerEvent): void {
		if (!gPointers.has(e.pointerId)) return;
		e.stopPropagation();
		gPointers.set(e.pointerId, e.clientX);
		if (gPointers.size >= 2) {
			const [a, b] = [...gPointers.values()];
			const dist = Math.abs(a - b);
			if (gPinchLast > 0 && dist > 0) zoomGraph((a + b) / 2, gPinchLast / dist);
			gPinchLast = dist;
			gMoved = true;
			return;
		}
		if (!gMoved && Math.hypot(e.clientX - gDownX, e.clientY - gDownY) > 6) gMoved = true;
		if (gMoved && isGraphZoomed) {
			panGraph(e.clientX - gPanLast);
			gPanLast = e.clientX;
		}
	}

	function graphPointerUp(e: PointerEvent): void {
		gpEl?.releasePointerCapture?.(e.pointerId);
		gPointers.delete(e.pointerId);
		// A stationary, brief press with no pointers left = a tap.
		if (!gMoved && gPointers.size === 0 && performance.now() - gDownT < 350) {
			const t = performance.now();
			if (isGraphZoomed && t - gLastTapT < 300) {
				resetGraphZoom(); // double-tap while zoomed → back to full range
				gLastTapT = 0;
			} else {
				gLastTapT = t;
				jumpToGraphX(gDownX);
			}
		}
		// A finger lifted mid-pinch → re-anchor the pan to the one still down.
		if (gPointers.size === 1) gPanLast = [...gPointers.values()][0];
	}

	function graphWheel(e: WheelEvent): void {
		if (!graphData) return;
		e.preventDefault();
		zoomGraph(e.clientX, e.deltaY > 0 ? 1.2 : 1 / 1.2);
	}

	// ── Camera ─────────────────────────────────────────────────────────────────
	const initialViewState = { longitude: 0, latitude: 20, zoom: 1, pitch: 0, bearing: 0 };

	function mapZoom(): number {
		return map?.getZoom() ?? 14;
	}

	function fitToTrack(): void {
		if (!viewportManager || positions.length === 0) return;
		if (positions.length === 1) {
			const p = positions[0];
			viewportManager.goTo(
				{ longitude: p.lng, latitude: p.lat, zoom: 14, pitch: 45 },
				ViewportPriority.URL_SYNC
			);
			return;
		}
		let minLng = Infinity,
			minLat = Infinity,
			maxLng = -Infinity,
			maxLat = -Infinity;
		for (const p of positions) {
			if (p.lng < minLng) minLng = p.lng;
			if (p.lng > maxLng) maxLng = p.lng;
			if (p.lat < minLat) minLat = p.lat;
			if (p.lat > maxLat) maxLat = p.lat;
		}
		// Fit AND tilt in one move so the track reads as a 3D ribbon from the start.
		viewportManager.fitBounds(
			[
				[minLng, minLat],
				[maxLng, maxLat]
			],
			{ padding: 60, maxZoom: 15, pitch: 45 }
		);
	}

	function flyToLatest(): void {
		const at = latest ?? lastKnown;
		if (!viewportManager || !at) return;
		viewportManager.goTo(
			{ longitude: at.lng, latitude: at.lat, zoom: Math.max(mapZoom(), 15), pitch: 45 },
			ViewportPriority.URL_SYNC
		);
	}

	// ── Follow / playback (shared engine) ───────────────────────────────────────
	// The ViewportManager owns the whole follow camera (per-frame loop, heading
	// spring, gesture yield + 2 s auto-resume, double-click hard-disengage). This
	// page only hands it a target source per mode: play → trackSample at the
	// playhead, scrub → trackSample at the scrub time, LIVE →
	// null, which falls back to the VM's internal live buffer (fed via pushFix
	// from the WS). Exactly the trip-replay source shape.
	const followSource = () => {
		// Centre on the current playhead — no CAM_LAG path-trail. The 800 ms trail
		// (playbackClock) existed to avoid whip-around on turns, but the critically
		// damped heading spring now does that on its own; the position trail only made
		// the followed point run ahead of the camera ("springt davon"), the worse the
		// faster you play. Scrub already samples its exact time.
		// `!dragging`: mid-drag the user owns the playhead, so follow THEM — otherwise the
		// camera kept chasing the clock, which is still running underneath the drag.
		const ts = playing && !dragging ? clock.playheadTs : scrubTs;
		return ts === null || positions.length === 0 ? null : trackSample(positions, ts);
	};

	/**
	 * LIVE parks the playhead on the latest fix AND takes the camera there, following.
	 *
	 * It used to only pan once, leaving `followMode` (the ▲ toggle) as the sole way to
	 * get a following camera. That split existed so Play could not be starved of the
	 * camera by LIVE owning it — Play now engages follow on its own (armPlayFollow), so
	 * both entry points can take it and ▲ stays the explicit off switch. A one-off pan
	 * was the wrong shape for LIVE anyway: it parked the camera on a fix the very next
	 * WS frame then drifted away from.
	 */
	function engageLive(): void {
		pausePlay();
		scrubTs = null;
		if (!latest) return;
		if (!followMode && viewportManager) {
			followMode = true;
			cameraMoved = true; // follow drives the camera off the start overview
			// No zoom override: LIVE runs at real speed, which is what the configured
			// engageZoomMin is tuned for (unlike playback — see PLAY_ZOOM_AT_1X).
			viewportManager.beginFollow(followSource);
		}
		// STRICTLY after beginFollow, which starts by calling endFollow() → engine.reset().
		// While following AND live the source yields null and the VM falls back to this
		// internal buffer, so seeding it is what makes the camera engage NOW instead of on
		// the next WS fix — and seeding before the begin would just be reset away.
		viewportManager?.pushFix(latest);
	}

	/** The camera follow toggle — orthogonal to LIVE / scrub / play. */
	function toggleFollow(): void {
		followMode = !followMode;
		if (!followMode) {
			viewportManager?.endFollow();
			return;
		}
		cameraMoved = true; // follow drives the camera off the start overview
		viewportManager?.beginFollow(followSource, playing ? playZoom(speedMult) : undefined);
		if (latest) viewportManager?.pushFix(latest);
	}

	// Play: the shared PlaybackClock advances scrubTs (the timeline playhead), so
	// marker/gauge/graph cursor all follow it — and so does the camera while
	// following. Reaching the live end drops back to LIVE.
	const clock = new PlaybackClock({
		positions: () => positions,
		onFrame: (ts, _idx, crossed) => {
			// While the user is dragging, THEY own the playhead. Without this the clock
			// overwrote scrubTs on every frame, so a drag during playback was undone as
			// fast as it was made and the playhead could not be moved at all. On release
			// the clock is seeked to where they dropped it (timelinePointerUp).
			if (dragging) return;
			scrubTs = ts;
			if (followMode) for (let i = 0; i < crossed; i++) viewportManager?.noteInputFix();
			// The camera moves in the callback that moves the marker.
			if (followMode) viewportManager?.followNow();
			loader.maybeAdvance(ts, mapZoom(), clock.speedMult);
			coarseHold?.frame(followMode, clock, positions);
		},
		onEnd: () => {
			playing = false;
			scrubTs = null;
			coarseHold?.stop();
		}
	});
	// The clock runs at the speed the chip shows.
	$effect(() => {
		clock.speedMult = speedMult;
	});

	function togglePlay(): void {
		if (playing) {
			pausePlay();
			return;
		}
		if (positions.length < 2) return;
		// From LIVE play the whole recorded track; from a scrub position continue there.
		const fromTs = scrubTs ?? positions[0].ts;
		ensureDetail(fromTs);
		clock.play(fromTs);
		playing = clock.playing;
		if (playing) armPlayFollow();
	}

	/** Deferred camera engage — see PLAY_INTRO_MS. */
	let introTimer: ReturnType<typeof setTimeout> | null = null;

	/**
	 * Show the whole trip, wait, then engage. The overview is the only frame that
	 * carries the shape of the journey, so this re-fits it (the viewer may have panned)
	 * and holds it while the marker starts moving; after the beat the camera drops onto
	 * the playhead, the VM's engage-once floor supplying the zoom.
	 *
	 * `engage` runs when the beat ends and is what actually takes the camera, so each
	 * caller keeps its own zoom and its own live/playback source. It is skipped if the
	 * intent lapsed meanwhile (`stillWanted`) or the user engaged follow themselves —
	 * they have chosen their framing and re-fitting would throw it away.
	 */
	function armFollowIntro(stillWanted: () => boolean, engage: () => void): void {
		if (followMode || introTimer !== null) return;
		fitToTrack();
		introTimer = setTimeout(() => {
			introTimer = null;
			if (followMode || !viewportManager || !stillWanted()) return;
			engage();
		}, PLAY_INTRO_MS);
	}

	function armPlayFollow(): void {
		const engage = () => {
			followMode = true;
			cameraMoved = true; // follow drives the camera off the start overview
			viewportManager?.beginFollow(followSource, playZoom(speedMult));
		};
		// The viewer already moved the camera off its start framing → don't reposition
		// at all; engage on their view. The overview intro exists to re-fit a camera
		// still sitting on the start overview — re-fitting one they have since panned or
		// zoomed is an out-and-back that reads as a bug. (Untouched → intro still
		// runs; the re-fit is then a no-op that keeps its "see the shape first" hold.)
		if (cameraMoved) {
			engage();
			return;
		}
		armFollowIntro(() => playing, engage);
	}

	function pausePlay(): void {
		if (introTimer !== null) {
			clearTimeout(introTimer);
			introTimer = null;
		}
		clock.pause();
		coarseHold?.stop();
		playing = false;
	}

	function cycleSpeed(): void {
		const before = playZoom(speedMult);
		speedMult = PLAY_SPEEDS[(PLAY_SPEEDS.indexOf(speedMult) + 1) % PLAY_SPEEDS.length];
		if (!playing || !followMode || !viewportManager) return;
		// The camera takes the new speed's zoom unless the viewer chose their own.
		if (Math.abs(viewportManager.followZoom - before) <= PLAY_ZOOM_SLACK) {
			viewportManager.zoomFollow(playZoom(speedMult));
		}
	}

	// ── Data load (LOD overview + inner windows, shared with /trip-replay) ──────
	// Constructed in onMount (a closure) so the static `data.layerConfig` read is
	// not a reactive top-level capture; used only post-mount (onMount / map / WS).
	let loader!: LodTrackLoader;

	let trackLoaded = false; // the overview landed at least once
	// Guards the poll's retry: loader.loadOverview aborts its predecessor, so a
	// retry fired into a still-running load cancelled it — on a link slower than
	// the poll period the first overview never completed at all.
	let overviewInFlight = false;
	// The overview is asked for on mount, beside the map; what needs both waits.
	const framing = onceBoth(frameTrack);
	const framingLast = onceBoth(() => {
		if (!lastKnown || cameraMoved) return;
		viewportManager?.goTo(
			{ longitude: lastKnown.lng, latitude: lastKnown.lat, zoom: 14, pitch: 45 },
			ViewportPriority.URL_SYNC
		);
	});

	function frameTrack(): void {
		// A LIVE device gets the same treatment as Play — whole trip first, then the
		// camera drops onto it — because opening the link IS already the live state:
		// the LIVE button is disabled while live and following, so nothing else would
		// ever hand the camera over. A stale device keeps the overview instead:
		// chasing a fix that has not moved for hours throws the trip away.
		//
		// Judged when the beat ENDS, off the same reactive age the header renders.
		// Judging it here instead read the newest point of the OVERVIEW LOD, which
		// lags the live edge — the page said "live" while the camera had already
		// decided the device was stale and stayed on the overview.
		// Not over a view the viewer chose while there was no track.
		if (!cameraMoved)
			armFollowIntro(() => recentlyActive && !playing && scrubTs === null, engageLive);
		// Fine detail around the playhead end (the live edge, or the window end).
		if (latest) loader.requestInner(latest.ts, mapZoom());
	}

	async function loadOverview(): Promise<void> {
		overviewInFlight = true;
		try {
			const pos = await loader.loadOverview(
				new Date(data.viewFrom),
				data.live ? null : new Date(data.viewTo!)
			);
			if (pos === null) return; // superseded by a newer load
			trackLoaded = true;
			failed = false;
			if (pos.length > 0) framing.data();
		} catch {
			// Keep whatever is on screen; go red only when there is nothing at all.
			// The always-on poll keeps retrying this load until it lands.
			failed = positions.length === 0;
		} finally {
			loading = false;
			overviewInFlight = false;
		}
	}

	/** Make sure fine detail is loaded around `ts` (scrub/tap/play jumps). */
	function ensureDetail(ts: number): void {
		if (loader.isOutsideInner(ts)) loader.requestInner(ts, mapZoom());
	}

	// Viewport → detail: after any camera move, refine the map's current bbox at
	// the current zoom's LOD (no-op in the loader when a held patch already covers
	// it). This is what lets a zoom into any mid-track region refine it, not only the
	// one around the playhead. Server-side exact-geometry visibility (bbox).
	const refineScheduler = createBurstDebounce(refineVisible);

	function refineVisible(): void {
		if (map) maxSegLenDeg = loader.refineView(map.getBounds(), mapZoom(), maxSegLenDeg);
	}

	// ── The link's end ──────────────────────────────────────────────────────────
	// Over, ended or locked again: the page is loaded anew from the server, and
	// nothing of the track stays behind.
	const leave = () => location.reload();
	const gone = (status: number) => status === 403 || status === 404;

	async function readAhead(): Promise<void> {
		const from = new Date(Date.now() - 60_000).toISOString();
		try {
			const res = await fetch(`${trackUrl()}?ahead=1&zoom=20&from=${encodeURIComponent(from)}`, {
				cache: 'no-store'
			});
			if (gone(res.status)) return leave();
			if (res.ok) {
				ahead = (await res.json()).ahead ?? null;
				now = Date.now();
			}
		} catch {
			// Offline: the last answer stands until the next one.
		}
	}

	// ── A changed link ──────────────────────────────────────────────────────────
	// Its sharer switched something: the page's own data, the track and the way
	// ahead are read anew, and the camera stays where it is.
	async function refresh(): Promise<void> {
		try {
			await invalidateAll();
			if (destroyed) return;
			sentLast = null;
			if (data.live) void readAhead();
			await loadOverview();
			if (latest) loader.requestInner(latest.ts, mapZoom());
			refineScheduler.schedule();
		} catch {
			// Offline: the poll keeps the track, the next socket asks again.
		}
	}

	// The link owner's names, when the link shows them.
	let labelMap = $state.raw<maplibregl.Map | null>(null);
	let labels: ReturnType<typeof mountPlaceLabels> | null = null;
	$effect(() => {
		if (!labelMap) return;
		const names = data.places;
		if (names.length) labels ??= mountPlaceLabels(labelMap);
		labels?.set(names);
	});

	// ── Live WebSocket (?token=…) with poll fallback ────────────────────────────
	let ws: WebSocket | null = null;
	let wsRetry: ReturnType<typeof setTimeout> | null = null;
	let poll: ReturnType<typeof setInterval> | null = null;
	let destroyed = false;
	let socketLost = false;

	function wsUrl(): string {
		const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
		return `${proto}//${location.host}/ws/traccar?token=${encodeURIComponent(shareToken)}`;
	}

	function ingestFrame(text: string): void {
		let frame: { positions?: unknown; changed?: unknown };
		try {
			frame = JSON.parse(text);
		} catch {
			return;
		}
		if (frame.changed) return void refresh();
		const list = Array.isArray(frame.positions) ? frame.positions : [];
		const appended: Pos[] = [];
		for (const p of list as Record<string, unknown>[]) {
			const lat = Number(p.latitude);
			const lng = Number(p.longitude);
			if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) continue;
			const ts = p.fixTime ? new Date(String(p.fixTime)).getTime() : Date.now();
			if (!Number.isFinite(ts)) continue;
			const fix: Pos = {
				ts,
				lat,
				lng,
				// Live frames are Traccar-native → speed in KNOTS.
				speed: (Number(p.speed) || 0) * KNOTS_TO_KMH,
				course: Number(p.course) || 0,
				alt: Number(p.altitude) || 0
			};
			if (loader.appendLive(fix)) appended.push(fix);
		}
		if (appended.length) {
			// Feed the follow buffer too — LIVE mode's camera samples it. As one update:
			// a batch arrived together.
			viewportManager?.pushFix(appended);
			now = Date.now();
			// The first fix after the last known position: the camera goes to it.
			if (sentLast) framing.data();
		}
	}

	function startPoll(): void {
		if (poll || destroyed) return;
		poll = setInterval(() => {
			// Until an overview with DATA landed, the poll is the retry loop for it —
			// gated on overviewInFlight so a slow first load is never aborted by its
			// own retry. `hasOverview` matters beyond `trackLoaded`: a share opened
			// before its trip starts loads an EMPTY overview successfully, and
			// topUpTail bails on an empty skeleton, so without the re-check a WS-less
			// viewer sat on "keine Positionen" forever. Afterwards it re-syncs the
			// live edge from the DB — always, WS healthy or not: the WS only streams
			// fixes from "now" on, so the span the loader hadn't ingested at page
			// load (and any WS outage) is only ever healed by this fetch, which also
			// re-thins the raw appended tail as the pruned front advances.
			if (!trackLoaded || !loader.hasOverview) {
				if (!overviewInFlight) void loadOverview();
			} else loader.topUpTail();
		}, POLL_MS);
	}
	function stopPoll(): void {
		if (poll) {
			clearInterval(poll);
			poll = null;
		}
	}
	function scheduleReconnect(): void {
		if (destroyed || wsRetry) return;
		wsRetry = setTimeout(() => {
			wsRetry = null;
			connectWs();
		}, WS_RETRY_MS);
	}

	function connectWs(): void {
		if (destroyed) return;
		try {
			ws = new WebSocket(wsUrl());
		} catch {
			scheduleReconnect();
			return;
		}
		// A socket after a lost one: a change may have gone by unheard.
		ws.onopen = () => {
			if (socketLost) void refresh();
			socketLost = false;
		};
		ws.onmessage = (e: MessageEvent) => {
			if (typeof e.data === 'string') ingestFrame(e.data);
			else if (e.data instanceof Blob) void e.data.text().then(ingestFrame);
		};
		ws.onerror = () => {
			try {
				ws?.close();
			} catch {
				/* already closing */
			}
		};
		ws.onclose = (e: CloseEvent) => {
			ws = null;
			socketLost = true;
			// 1008: the relay ended the socket because the link was revoked or has
			// expired. A reconnect would be refused.
			if (e.code === 1008) leave();
			else scheduleReconnect();
		};
	}

	// ── Lifecycle ────────────────────────────────────────────────────────────────
	function onMapReady(m: maplibregl.Map, container: HTMLDivElement): () => void {
		map = m;
		coarseHold = new CoarseHold(m);
		// The shared camera authority. Gesture yield/resume and the double-click
		// hard-disengage live in the VM; it reports the latter so the LIVE button
		// reflects it.
		viewportManager = new ViewportManager(m, initialViewState, {
			engageZoomMin: 15,
			onFollowDisengage: () => (followMode = false),
			// Once the viewer takes the camera, Play stops re-fitting to the overview.
			onUserGesture: () => (cameraMoved = true)
		});
		// Camera settled (pan, zoom, follow step) → refine what it shows. Burst-
		// debounced with a max-wait (see refineScheduler) — a following camera fires
		// moveend ~60/s, so a plain debounce would never elapse.
		m.on('moveend', () => refineScheduler.schedule());
		// Tag THIS page's map container so the control-offset CSS (in the style
		// block) can target its maplibre control corner without touching MapShell or
		// any other route, and so the on-map UI inherits the measured offset var.
		mapEl = container;
		container.classList.add('tripshare-map');
		applyCtrlOffset();
		const hideBackLink = data.back ? showBackLink(container) : null;
		labelMap = m;
		m.on('load', () => {
			m.resize();
			framing.map();
			framingLast.map();
		});
		return () => {
			hideBackLink?.();
			labels?.destroy();
			labels = null;
			labelMap = null;
			refineScheduler.cancel();
			viewportManager?.destroy();
			viewportManager = null;
			coarseHold?.stop();
			coarseHold = null;
			map = null;
			mapEl = null;
		};
	}

	// Offset the map controls clear of this page's own chrome. Both bars are dynamic
	// (the top bar's chips wrap; the play bar stacks on narrow screens), so measure
	// them and publish the offsets as CSS vars ON the map container — the overlay
	// (controls, gauge, graph toggle, play bar) all render inside it and inherit
	// them, and only this route sets the vars + the `.tripshare-map` class.
	function applyCtrlOffset(): void {
		if (!mapEl) return;
		if (topbarEl)
			mapEl.style.setProperty('--tripshare-ctrl-top', `${topbarEl.offsetHeight + 12}px`);

		// Height of the play bar, so the maplibre bottom controls sit above it instead
		// of under it. 0 before the track loads (no bar yet).
		const bar = playbarEl?.offsetHeight ?? 0;
		mapEl.style.setProperty('--tripshare-ctrl-bottom', `${bar + 8}px`);

		// The gauge clears the attribution row too, so it never covers the map credits
		// (which wrap to two lines on a phone — hence measured, not guessed).
		const attrib = mapEl.querySelector<HTMLElement>('.maplibregl-ctrl-bottom-right');
		mapEl.style.setProperty(
			'--tripshare-gauge-bottom',
			`${bar + 8 + (attrib?.offsetHeight ?? 0) + 6}px`
		);
	}

	// One observer for every bar whose height feeds those offsets: the top bar (chips
	// wrap), the play bar (mounts with the track, buttons wrap to their own row on a
	// phone) and the attribution. Each only changes SIZE here — the vars move things,
	// so this cannot feed back into itself.
	$effect(() => {
		if (!mapEl || typeof ResizeObserver === 'undefined') return;
		const ro = new ResizeObserver(() => applyCtrlOffset());
		if (topbarEl) ro.observe(topbarEl);
		if (playbarEl) ro.observe(playbarEl);
		const attrib = mapEl.querySelector('.maplibregl-ctrl-bottom-right');
		if (attrib) ro.observe(attrib);
		applyCtrlOffset();
		return () => ro.disconnect();
	});

	onMount(() => escStopsFollow(() => followMode, toggleFollow));

	onMount(() => {
		// Keep a press on the transport row from bubbling to MapLibre's drag handler (the
		// row is inside the map container). Bound here, not inline, so the div needs no
		// ARIA role — the buttons inside carry the semantics.
		const stopBtnDrag = (e: PointerEvent) => e.stopPropagation();
		btnsEl?.addEventListener('pointerdown', stopBtnDrag);

		loader = new LodTrackLoader({
			layerConfig: data.layerConfig,
			fetchWindow: async (from, to, zoom, signal, bbox) => {
				const res = await fetch(
					`${trackUrl()}?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}&zoom=${zoom}${bbox ? `&bbox=${bbox.west},${bbox.south},${bbox.east},${bbox.north}` : ''}`,
					{ cache: 'no-store', signal }
				);
				if (gone(res.status)) leave();
				if (!res.ok) throw new Error(String(res.status));
				const body = await res.json();
				// Full-window distance and top speed, sent with overview responses. Null on the
				// others and when unavailable: the last values stay, and with none yet the
				// stats block falls back to the loaded points.
				if (typeof body.metadata?.distanceKm === 'number')
					serverDistanceKm = body.metadata.distanceKm;
				if (typeof body.metadata?.maxKmh === 'number') serverMaxKmh = body.metadata.maxKmh;
				if (body.last) {
					sentLast = body.last;
					framingLast.data();
				}
				return { positions: body.positions ?? [], detail: body.metadata?.detail ?? '' };
			},
			onData: (pos, _det, base) => {
				positions = pos;
				basePositions = base;
				now = Date.now();
			}
		});
		const tick = setInterval(() => (now = Date.now()), 10_000);
		const end =
			data.endsAt === null
				? undefined
				: setTimeout(
						leave,
						Math.min(Math.max(data.endsAt - Date.now() + 1500, END_RECHECK_MS), 2 ** 31 - 1)
					);
		let aheadTimer: ReturnType<typeof setInterval> | undefined;
		void loadOverview().then(() => connectWs());
		startPoll();
		if (data.live) {
			void readAhead();
			aheadTimer = setInterval(() => void readAhead(), AHEAD_MS);
		}
		return () => {
			destroyed = true;
			clearInterval(tick);
			clearTimeout(end);
			clearInterval(aheadTimer);
			btnsEl?.removeEventListener('pointerdown', stopBtnDrag);
			pausePlay();
			loader.destroy();
			stopPoll();
			if (wsRetry) clearTimeout(wsRetry);
			ws?.close();
			ws = null;
		};
	});

	// ── Timeline interaction ─────────────────────────────────────────────────────
	// Map a pointer x back to a time within the domain, then let `selectedIndex`
	// snap it to the nearest fix. Releasing at/near the far right returns to LIVE.
	function tsFromClientX(clientX: number): number {
		if (!timelineEl) return domainEnd;
		const rect = timelineEl.getBoundingClientRect();
		const frac = Math.min(1, Math.max(0, (clientX - rect.left) / Math.max(1, rect.width)));
		return domainStart + frac * Math.max(1, domainEnd - domainStart);
	}
	function timelinePointerDown(e: PointerEvent): void {
		if (positions.length === 0) return;
		// The timeline renders INSIDE the map container, so without this the pointerdown
		// bubbles on to MapLibre's drag handler and the map pans while you scrub — which is
		// why aiming for the playhead so often just dragged the map instead.
		e.stopPropagation();
		e.preventDefault();
		dragging = true;
		timelineEl?.setPointerCapture?.(e.pointerId);
		scrubTs = tsFromClientX(e.clientX);
	}
	function timelinePointerMove(e: PointerEvent): void {
		if (!dragging) return;
		e.stopPropagation();
		scrubTs = tsFromClientX(e.clientX);
	}
	function timelinePointerUp(): void {
		if (!dragging) return;
		dragging = false;
		// Released at/near the far right → back to LIVE (follow new fixes). Playback has
		// nowhere left to run, so stop it rather than let the clock drag the playhead off
		// LIVE again on its next frame.
		if (playheadFrac >= 0.985) {
			pausePlay();
			scrubTs = null;
			return;
		}
		// Dropped mid-track while playing → carry on from there, don't snap back to where
		// the clock had got to during the drag.
		if (playing && scrubTs !== null) {
			ensureDetail(scrubTs);
			clock.seek(scrubTs);
		}
	}
	function timelineKey(e: KeyboardEvent): void {
		if (positions.length === 0) return;
		const last = positions.length - 1;
		let idx = selectedIndex < 0 ? last : selectedIndex;
		if (e.key === 'ArrowRight') idx = Math.min(last, idx + 1);
		else if (e.key === 'ArrowLeft') idx = Math.max(0, idx - 1);
		else if (e.key === 'End') idx = last;
		else if (e.key === 'Home') idx = 0;
		else return;
		e.preventDefault();
		scrubTs = idx >= last ? null : positions[idx].ts;
	}

	// ── Formatters ───────────────────────────────────────────────────────────────
	function haversineKm(a: Pos, b: Pos): number {
		const R = 6371;
		const dLat = ((b.lat - a.lat) * Math.PI) / 180;
		const dLng = ((b.lng - a.lng) * Math.PI) / 180;
		const s =
			Math.sin(dLat / 2) ** 2 +
			Math.cos((a.lat * Math.PI) / 180) *
				Math.cos((b.lat * Math.PI) / 180) *
				Math.sin(dLng / 2) ** 2;
		return R * 2 * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
	}

	function formatDuration(ms: number): string {
		const s = Math.floor(ms / 1000);
		const h = Math.floor(s / 3600);
		const m = Math.floor((s % 3600) / 60);
		if (h > 0) return `${h} h ${m} min`;
		if (m > 0) return `${m} min`;
		return `${s} s`;
	}
</script>

<svelte:head>
	<title>{preview.title}</title>
	<!-- Chat/link preview. Without these a share link posts as a bare URL with a
	     random 43-char token and no card, which reads as spam.

	     Says who only where the link shows the device's name, and nothing of where
	     or how far. No device id appears anywhere on the page, its SSR payload or
	     the /track JSON.

	     No og:url: that would re-emit the token into the page body, which this route
	     deliberately never does (see +page.server.ts). Cards render without it. -->
	<meta property="og:type" content="website" />
	<meta property="og:site_name" content="KalaMaps" />
	<meta property="og:title" content={preview.title} />
	<meta property="og:description" content={preview.text} />
	<meta name="description" content={preview.text} />
	<meta name="twitter:card" content="summary" />
</svelte:head>

<MapShell {initialViewState} onmapready={onMapReady}>
	{#snippet overlay(m)}
		{#if m}
			<DeckGLOverlay map={m} layerConfigs={deckLayerConfigs} on:featureClick={onPathClick} />
		{/if}
		<!-- Wrapper exists purely to scope the gauge's bottom offset to this page
		     (see .gaugeslot in the style block) without touching the shared component. -->
		{#if data.speed}<div class="gaugeslot"><VehicleGauges speed={gaugeSpeed} /></div>{/if}

		<!-- Centred load / wait state. Visible from page open (positions empty +
		     initial /track in flight), independent of the graph toggle. What cannot be
		     shown is a notice. -->
		{#if positions.length === 0 && !lastKnown && (loading || (data.live && !failed))}
			<div class="loadstate" role="status" aria-live="polite">
				{#if loading}
					<span class="spinner" aria-hidden="true"></span>
					<span>Loading…</span>
				{:else}
					<span>Waiting for the first position</span>
				{/if}
			</div>
		{/if}

		<!-- Elevation + speed graph toggle (top-left; hidden while the panel is open).
		     Lives inside the map container so it inherits the measured offset var. -->
		{#if !showGraph}
			<button
				class="graphtoggle"
				class:active={showGraph}
				aria-pressed={showGraph}
				title="Height chart"
				onclick={() => (showGraph = !showGraph)}
			>
				<svg viewBox="0 0 24 24" aria-hidden="true">
					<polyline
						points="3,17 9,11 13,14 21,5"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
					/>
					<line
						x1="3"
						y1="21"
						x2="21"
						y2="21"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
					/>
				</svg>
			</button>
		{/if}

		<!-- Top strip: zoomable elevation + speed graph. Sits directly under the top
		     bar via the same measured --tripshare-ctrl-top offset; right-cleared of the
		     top-right map controls; never over the bottom-right gauges. -->
		{#if showGraph}
			<div class="graphpanel">
				<div class="graphhead">
					<!-- Close sits at the LEFT, where the open toggle is — so the panel is
					     dismissed from the same side it was opened (top-right holds the map
					     zoom controls). -->
					<button class="gclose" aria-label="Close the chart" onclick={() => (showGraph = false)}
						>×</button
					>
					<span class="gtitle">{data.speed ? 'Height and speed' : 'Height'}</span>
					<span class="glegend">
						<span class="gk gk-alt">Height</span>
						{#if data.speed}<span class="gk gk-sp">Speed</span>{/if}
					</span>
					{#if isGraphZoomed}
						<button class="greset" title="Reset zoom" onclick={resetGraphZoom}>⤢ Reset</button>
					{/if}
				</div>
				{#if graphData}
					<div
						class="gplot"
						bind:this={gpEl}
						role="application"
						aria-label="Chart: tap to jump there, scroll or pinch to zoom"
						title="Scroll or pinch: zoom · drag: move · tap: jump there · double tap: reset"
						onpointerdown={graphPointerDown}
						onpointermove={graphPointerMove}
						onpointerup={graphPointerUp}
						onpointercancel={graphPointerUp}
						onwheel={graphWheel}
					>
						<svg
							class="gsvg"
							viewBox={`0 0 ${graphData.W} ${graphData.H}`}
							preserveAspectRatio="none"
							role="img"
							aria-label="Height along the way"
						>
							<polyline
								class="gline-alt"
								points={graphData.altLine}
								vector-effect="non-scaling-stroke"
							/>
							{#if data.speed}
								<polyline
									class="gline-sp"
									points={graphData.spLine}
									vector-effect="non-scaling-stroke"
								/>
							{/if}
							{#if graphCursorX !== null}
								<line
									class="gcursor"
									x1={graphCursorX}
									x2={graphCursorX}
									y1="0"
									y2={graphData.H}
									vector-effect="non-scaling-stroke"
								/>
							{/if}
						</svg>
					</div>
					<div class="gaxis">
						<span
							>{graphData.useDist
								? `${graphData.dxLo.toFixed(1)} km`
								: `${Math.round(graphData.dxLo)}`}</span
						>
						<span class="gmid"
							>Height {Math.round(graphData.minAlt)}–{Math.round(graphData.maxAlt)} m{data.speed
								? ` · max ${Math.round(graphData.maxSp)} km/h`
								: ''}{isGraphZoomed ? ' · zoomed' : ''}</span
						>
						<span
							>{graphData.useDist
								? `${graphData.dxHi.toFixed(1)} km`
								: `${Math.round(graphData.dxHi)}`}</span
						>
					</div>
				{:else}
					<div class="gempty">
						{loading ? 'Loading…' : failed ? 'No data available' : 'No positions'}
					</div>
				{/if}
			</div>
		{/if}

		<!-- Bottom timeline: draggable playhead + a pulsing "live" point at the far
		     right. Container is click-through except the track/button (map stays
		     draggable); it sits below the bottom-right gauge with no overlap. -->
		{#if positions.length}
			<div class="timeline" bind:this={playbarEl} use:noticeClear>
				<div
					class="tl-track"
					bind:this={timelineEl}
					role="slider"
					tabindex="0"
					aria-label="Timeline: drag to move through it"
					aria-valuemin={domainStart}
					aria-valuemax={domainEnd}
					aria-valuenow={selectedPos ? selectedPos.ts : domainEnd}
					onpointerdown={timelinePointerDown}
					onpointermove={timelinePointerMove}
					onpointerup={timelinePointerUp}
					onpointercancel={timelinePointerUp}
					onkeydown={timelineKey}
				>
					<div class="tl-fill" style={`width:${(playheadFrac * 100).toFixed(2)}%`}></div>
					<div class="tl-live" class:on={isLive}></div>
					<div
						class="tl-head"
						class:scrub={isScrubbing}
						style={`left:${(playheadFrac * 100).toFixed(2)}%`}
					></div>
				</div>
				<div class="tl-labels">
					<span>{stamp(domainStart)}</span>
					<span class="tl-now"
						>{isScrubbing && selectedPos
							? `${stamp(selectedPos.ts)}${data.speed ? ` · ${Math.round(selectedPos.speed)} km/h` : ''}`
							: ''}</span
					>
					<!-- Grouped so the whole control row can wrap below the stamps on a phone
					     (flex-basis:100%) instead of the three buttons breaking apart. The
					     pointerdown that keeps a press-and-drift from panning the map is bound
					     in onMount (btnsEl), not inline, so this stays a plain non-interactive
					     container (no a11y role needed). -->
					<div class="tl-btns" bind:this={btnsEl}>
						<button
							class="tl-livebtn"
							aria-label={playing ? 'Pause' : 'Play'}
							disabled={positions.length < 2}
							onclick={togglePlay}>{playing ? '⏸ Pause' : '▶ Play'}</button
						>
						<button class="tl-livebtn" aria-label="Playback speed" onclick={cycleSpeed}
							>{speedMult}×</button
						>
						<!-- Camera follow — independent of LIVE. Icon-only, so the row still fits
						     the text buttons on a phone. -->
						<button
							class="tl-livebtn followbtn"
							class:live={followMode}
							aria-pressed={followMode}
							aria-label="Camera follows"
							title={followMode ? 'Stop following (Esc)' : 'Let the camera follow'}
							onclick={toggleFollow}
						>
							<svg viewBox="0 0 24 24" aria-hidden="true"
								><path d="M12 2.5 4.8 20.2l7.2-3.8 7.2 3.8Z" /></svg
							>
						</button>
						<button
							class="tl-livebtn"
							class:live={!isScrubbing}
							disabled={!isScrubbing && followMode}
							onclick={engageLive}
							>{isScrubbing
								? data.live
									? 'back to LIVE'
									: 'to the end'
								: data.live
									? '● LIVE'
									: '● End'}</button
						>
					</div>
				</div>
			</div>
		{/if}
	{/snippet}

	<div
		class="topbar"
		bind:this={topbarEl}
		role="button"
		tabindex="0"
		title="Jump to the last position"
		onclick={flyToLatest}
		onkeydown={(e) => {
			if (e.key === 'Enter' || e.key === ' ') {
				e.preventDefault();
				flyToLatest();
			}
		}}
	>
		<div class="lead">
			<div class="lead-label">
				{lastKnown
					? data.name
						? `${data.name}, last known position`
						: 'Last known position'
					: (data.name ?? 'Last seen')}
			</div>
			<div class="lead-value">
				<span class="dot" class:live={isLive}></span>
				<span class="stamp">{latest || lastKnown ? stamp((latest ?? lastKnown)!.ts) : '–'}</span>
				<span class="age" class:live={isLive}>{ageLabel}</span>
			</div>
		</div>

		{#if stats}
			<div class="chips">
				<div class="chip">
					<span class="val">{stats.distanceKm.toFixed(1)}</span><span class="lbl">km</span>
				</div>
				<div class="chip">
					<span class="val">{formatDuration(stats.durationMs)}</span><span class="lbl">Time</span>
				</div>
				{#if data.speed}
					<div class="chip">
						<span class="val">{Math.round(stats.avgSpeed)}</span><span class="lbl">Ø km/h</span>
					</div>
					{#if topSpeed(maxSpeed, stats.avgSpeed) !== null}
						<div class="chip">
							<span class="val">{Math.round(maxSpeed)}</span><span class="lbl">Max km/h</span>
						</div>
					{/if}
				{/if}
			</div>
		{/if}

		{#if data.speed && stats}
			<div class="scale"><LegendBar /></div>
		{/if}

		<div class="meta">
			<span class="window" class:state={data.live}>{windowLabel}</span>
			{#if aheadLabel}<span class="window state">{aheadLabel}</span>{/if}
			{#if failed}
				<span class="warn">No data available</span>
			{:else if lastKnown}
				<span class="muted">Waiting for the first position</span>
			{:else if stats === null}
				<span class="muted">No positions</span>
			{/if}
		</div>
	</div>
</MapShell>

<Banner />

<style>
	.scale {
		min-width: 110px;
	}

	.topbar {
		position: absolute;
		top: 0;
		left: 0;
		right: 0;
		z-index: 5;
		display: flex;
		align-items: center;
		gap: 16px;
		flex-wrap: wrap;
		padding: 9px 14px;
		box-sizing: border-box;
		background: var(--km-glass-share);
		color: var(--km-glass-text-95);
		font:
			500 13px/1.25 -apple-system,
			BlinkMacSystemFont,
			'Segoe UI',
			Roboto,
			sans-serif;
		box-shadow: 0 4px 16px var(--km-shadow-35);
		backdrop-filter: blur(10px);
		-webkit-backdrop-filter: blur(10px);
		cursor: pointer;
		user-select: none;
	}
	.topbar:hover {
		background: var(--km-glass-share-hover);
	}

	.lead {
		display: flex;
		flex-direction: column;
		gap: 1px;
		flex-shrink: 0;
	}
	.lead-label {
		font-size: 10px;
		letter-spacing: 0.04em;
		text-transform: uppercase;
		color: var(--km-glass-text-50);
	}
	.lead-value {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.stamp {
		font-size: 17px;
		font-weight: 700;
		font-variant-numeric: tabular-nums;
	}
	.dot {
		width: 8px;
		height: 8px;
		border-radius: 50%;
		background: var(--km-tint-35);
		flex-shrink: 0;
	}
	.dot.live {
		background: var(--km-live);
		box-shadow: 0 0 0 0 var(--km-wash-live-60);
		animation: pulse 1.8s ease-out infinite;
	}
	.age {
		font-size: 12px;
		color: var(--km-glass-text-60);
	}
	.age.live {
		color: var(--km-live);
		font-weight: 700;
		text-transform: uppercase;
		letter-spacing: 0.05em;
	}

	.chips {
		display: flex;
		gap: 8px;
		flex: 1 1 auto;
		flex-wrap: nowrap;
		overflow-x: auto;
		-webkit-overflow-scrolling: touch;
		scrollbar-width: none;
	}
	.chips::-webkit-scrollbar {
		display: none;
	}
	.chip {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 1px;
		padding: 4px 10px;
		border-radius: 7px;
		background: var(--km-tint-05);
		flex-shrink: 0;
	}
	.chip .val {
		font-size: 14px;
		font-weight: 700;
		line-height: 1.1;
		font-variant-numeric: tabular-nums;
	}
	.chip .lbl {
		font-size: 10px;
		color: var(--km-glass-text-50);
		white-space: nowrap;
	}

	.meta {
		display: flex;
		flex-direction: column;
		align-items: flex-end;
		gap: 2px;
		margin-left: auto;
		flex-shrink: 0;
	}
	.window {
		font-size: 11px;
		color: var(--km-glass-text-50);
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}
	.meta .state {
		font-size: 13px;
		font-weight: 600;
		color: var(--km-glass-text-95);
	}
	.meta .warn {
		font-size: 11px;
		color: var(--km-danger-coral);
	}
	.meta .muted {
		font-size: 11px;
		color: var(--km-glass-text-60);
	}

	@keyframes pulse {
		0% {
			box-shadow: 0 0 0 0 var(--km-wash-live-55);
		}
		70% {
			box-shadow: 0 0 0 7px var(--km-wash-live-00);
		}
		100% {
			box-shadow: 0 0 0 0 var(--km-wash-live-00);
		}
	}

	/* Narrow screens: stack the lead above a horizontally-scrollable chip row and
	   drop the secondary window/meta line to the far side without forcing width. */
	@media (max-width: 640px) {
		.topbar {
			gap: 8px 12px;
			padding: 8px 12px;
		}
		.stamp {
			font-size: 15px;
		}
		.meta {
			order: 3;
			flex-basis: 100%;
			flex-direction: row;
			justify-content: space-between;
			align-items: center;
		}
	}

	/* ── /tripshare-scoped: push the top-right map controls below the top bar ──────
	   `.tripshare-map` is added (in JS, onMapReady) ONLY to this page's map
	   container, and this component's CSS only loads on this route — so this rule
	   can never reach another page's controls. `--tripshare-ctrl-top` is the bar
	   height, measured + set on the container; `!important` beats MapShell's
	   ≤1023px `top: 56px` app-chrome offset (which does not apply to this
	   chromeless view). */
	:global(.tripshare-map .maplibregl-ctrl-top-right) {
		top: var(--tripshare-ctrl-top, 60px) !important;
	}

	/* ── /tripshare-scoped: lift the BOTTOM map controls clear of the play bar ─────
	   MapShell's bottom offsets are written for the app-chrome pages: `bottom: 56px`
	   to clear the BottomMenu (≤1023px) and `left: var(--km-column)` to
	   clear the sidebar (≥1024px). This page is chromeless — no BottomMenu, no
	   sidebar — so those offsets were meaningless here: the scale bar floated 400px
	   in from the left, and the attribution + info button sat ON the play bar, where
	   they stole taps meant for the transport controls. Re-anchor to the left edge
	   and raise both containers by the measured bar height. Same `.tripshare-map`
	   scoping as above, so /map and /trip-replay keep MapShell's offsets untouched. */
	:global(.tripshare-map .maplibregl-ctrl-bottom-left),
	:global(.tripshare-map .maplibregl-ctrl-bottom-right) {
		bottom: var(--tripshare-ctrl-bottom, 64px) !important;
	}
	:global(.tripshare-map .maplibregl-ctrl-bottom-left) {
		left: 0 !important;
	}

	/* The speed gauge is the shared VehicleGauges component (also used by
	   /trip-replay), so its own `bottom` is left alone and overridden only here,
	   under this page's wrapper — it was landing on the play bar's right end, right
	   over the LIVE button. */
	.gaugeslot :global(.gauges) {
		bottom: var(--tripshare-gauge-bottom, 96px);
	}
	/* The gauge is bottom-right, the zoom controls are top-right. On a short viewport the
	   two close in and the gauge covers the +/- controls (measured: clear at 480px tall,
	   overlapping by 440px). Below the threshold there simply isn't room for both, so drop
	   the gauge and keep the controls usable. */
	@media (max-height: 460px) {
		.gaugeslot :global(.gauges) {
			display: none;
		}
	}

	/* Graph toggle — top-left, cleared below the bar via the same inherited var. */
	.graphtoggle {
		position: absolute;
		left: 12px;
		top: var(--tripshare-ctrl-top, 60px);
		z-index: 6;
		width: 34px;
		height: 34px;
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 0;
		border: none;
		border-radius: 8px;
		background: var(--km-glass-share);
		color: var(--km-glass-text-95);
		box-shadow: 0 2px 8px var(--km-shadow-40);
		backdrop-filter: blur(10px);
		-webkit-backdrop-filter: blur(10px);
		cursor: pointer;
	}
	.graphtoggle:hover {
		background: var(--km-glass-share-hover);
	}
	.graphtoggle.active {
		color: var(--km-live);
		box-shadow: 0 0 0 1px var(--km-wash-live-50);
	}
	.graphtoggle svg {
		width: 20px;
		height: 20px;
	}

	/* Graph panel — TOP strip, directly under the top bar via the same measured
	   offset var; right edge cleared of the top-right map controls (~50px). Never
	   over the bottom-right gauges (it's pinned to the top). */
	.graphpanel {
		position: absolute;
		left: 12px;
		right: 56px;
		top: var(--tripshare-ctrl-top, 60px);
		z-index: 7;
		max-width: 1100px;
		padding: 8px 10px 6px;
		box-sizing: border-box;
		border-radius: 10px;
		background: var(--km-glass-share);
		box-shadow: 0 6px 20px var(--km-shadow-45);
		backdrop-filter: blur(10px);
		-webkit-backdrop-filter: blur(10px);
		color: var(--km-glass-text-95);
	}
	.graphhead {
		display: flex;
		align-items: center;
		gap: 10px;
		margin-bottom: 4px;
	}
	.gtitle {
		font:
			700 12px/1.2 -apple-system,
			BlinkMacSystemFont,
			'Segoe UI',
			Roboto,
			sans-serif;
		letter-spacing: 0.02em;
	}
	.glegend {
		display: flex;
		gap: 10px;
		margin-left: auto;
	}
	.gk {
		font-size: 10px;
		display: flex;
		align-items: center;
		gap: 4px;
		color: var(--km-glass-text-70);
	}
	.gk::before {
		content: '';
		width: 12px;
		height: 2px;
		border-radius: 2px;
	}
	.gk-alt::before {
		background: var(--km-series-alt);
	}
	.gk-sp::before {
		background: var(--km-series-speed);
	}
	.gclose {
		border: none;
		background: transparent;
		color: var(--km-glass-text-60);
		font-size: 18px;
		line-height: 1;
		padding: 0 2px;
		cursor: pointer;
	}
	.gclose:hover {
		color: var(--km-text-strong);
	}
	.greset {
		border: none;
		border-radius: 6px;
		padding: 2px 7px;
		font-size: 10px;
		font-weight: 700;
		background: var(--km-tint-10);
		color: var(--km-glass-text-85);
		cursor: pointer;
	}
	.greset:hover {
		background: var(--km-tint-22);
	}
	/* Interaction surface: swallow touch gestures (pinch/pan) instead of scrolling
	   the page, and hint the tap-to-jump affordance. */
	.gplot {
		position: relative;
		touch-action: none;
		cursor: crosshair;
	}
	.gempty {
		height: 120px;
		display: flex;
		align-items: center;
		justify-content: center;
		font-size: 12px;
		color: var(--km-glass-text-60);
	}
	.gsvg {
		display: block;
		width: 100%;
		height: 120px;
	}
	.gline-alt {
		fill: none;
		stroke: var(--km-series-alt);
		stroke-width: 1.6;
		stroke-linejoin: round;
	}
	.gline-sp {
		fill: none;
		stroke: var(--km-series-speed);
		stroke-width: 1.6;
		stroke-linejoin: round;
	}
	.gcursor {
		stroke: var(--km-glass-text-50);
		stroke-width: 1;
		stroke-dasharray: 3 3;
	}
	.gaxis {
		display: flex;
		justify-content: space-between;
		gap: 8px;
		margin-top: 2px;
		font-size: 10px;
		color: var(--km-glass-text-50);
		font-variant-numeric: tabular-nums;
	}
	.gaxis .gmid {
		color: var(--km-glass-text-70);
		text-align: center;
	}

	/* Centred load / empty / error pill. Purely informational → click-through so the
	   map underneath stays draggable while it shows. */
	.loadstate {
		position: absolute;
		top: 50%;
		left: 50%;
		transform: translate(-50%, -50%);
		z-index: 8;
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 12px 18px;
		border-radius: 12px;
		background: var(--km-glass-share);
		color: var(--km-glass-text-95);
		font:
			600 14px/1.2 -apple-system,
			BlinkMacSystemFont,
			'Segoe UI',
			Roboto,
			sans-serif;
		box-shadow: 0 6px 20px var(--km-shadow-45);
		backdrop-filter: blur(10px);
		-webkit-backdrop-filter: blur(10px);
		pointer-events: none;
	}
	.spinner {
		width: 18px;
		height: 18px;
		border-radius: 50%;
		border: 2.5px solid var(--km-tint-25);
		border-top-color: var(--km-live);
		animation: spin 0.8s linear infinite;
	}
	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}

	/* Bottom timeline / play bar (pinned). Click-through except the track and the
	   buttons, so the map stays draggable. The bottom padding carries the safe-area
	   inset: without it the controls sit under the home indicator / browser chrome on
	   a phone, which is what made them hard to hit. */
	.timeline {
		position: absolute;
		left: 0;
		right: 0;
		bottom: 0;
		z-index: 6;
		padding: 8px 16px calc(10px + env(safe-area-inset-bottom, 0px));
		box-sizing: border-box;
		background: linear-gradient(to top, var(--km-glass-share), var(--km-glass-share-clear));
		pointer-events: none;
	}
	.tl-track {
		position: relative;
		height: 12px;
		border-radius: 6px;
		background: var(--km-tint-15);
		cursor: pointer;
		pointer-events: auto;
		touch-action: none;
	}
	/* The bar is deliberately thin, but the GRAB target must not be — aiming at a
	   12px sliver was hard even with a mouse. A pseudo-element is hit-tested as part
	   of its originating element, so this widens the pointer target to ~40px while
	   the existing handlers on .tl-track fire unchanged (they only read clientX, so
	   the extra vertical room costs nothing). */
	.tl-track::before {
		content: '';
		position: absolute;
		left: 0;
		right: 0;
		top: -14px;
		bottom: -14px;
	}
	.tl-head {
		transition: transform 0.1s ease-out;
	}
	.tl-track:hover .tl-head,
	.tl-head.scrub {
		transform: translateY(-50%) scale(1.2);
	}
	.tl-fill {
		position: absolute;
		left: 0;
		top: 0;
		bottom: 0;
		border-radius: 6px;
		background: var(--km-wash-track-60);
		pointer-events: none;
	}
	.tl-head {
		position: absolute;
		top: 50%;
		width: 16px;
		height: 16px;
		margin-left: -8px;
		transform: translateY(-50%);
		border-radius: 50%;
		background: var(--km-on-accent);
		border: 2px solid var(--km-wash-track-95);
		box-shadow: 0 1px 4px var(--km-shadow-50);
		pointer-events: none;
	}
	.tl-head.scrub {
		border-color: var(--km-series-alt);
	}
	.tl-live {
		position: absolute;
		right: -2px;
		top: 50%;
		width: 10px;
		height: 10px;
		margin-top: -5px;
		border-radius: 50%;
		background: var(--km-tint-38);
		pointer-events: none;
	}
	.tl-live.on {
		background: var(--km-live);
		box-shadow: 0 0 0 0 var(--km-wash-live-60);
		animation: pulse 1.8s ease-out infinite;
	}
	.tl-labels {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 8px;
		margin-top: 5px;
		font-size: 11px;
		color: var(--km-glass-text-60);
		font-variant-numeric: tabular-nums;
		pointer-events: none;
	}
	.tl-now {
		flex: 1 1 auto;
		text-align: center;
		color: var(--km-text-strong);
	}
	.tl-btns {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-shrink: 0;
	}
	/* These sit over a live map, so a 10%-white fill on the bar's gradient washed out to
	   nothing against bright terrain. Give them their own opaque chip + a real border, so
	   they read as controls no matter what is underneath. */
	.tl-livebtn {
		pointer-events: auto;
		/* One box model for every control in the row — text and the icon-only follow
		   button — so they are the same height whatever their content. Without this the
		   follow button (a 15px icon, tighter padding) sat a couple px shorter. */
		display: inline-flex;
		align-items: center;
		justify-content: center;
		/* Fixed, not min-height: the text buttons render ~28px and the icon-only follow
		   button's content is shorter, so min-height let it stay short. A definite height
		   makes every control identical; the mobile min-height:44px below still wins (it is
		   larger). */
		height: 28px;
		box-sizing: border-box;
		border: 1px solid var(--km-tint-22);
		border-radius: 6px;
		padding: 3px 9px;
		font-size: 11px;
		font-weight: 700;
		letter-spacing: 0.04em;
		background: var(--km-glass-share);
		color: var(--km-text-strong);
		box-shadow: 0 1px 6px var(--km-shadow-45);
		backdrop-filter: blur(6px);
		-webkit-backdrop-filter: blur(6px);
		cursor: pointer;
	}
	.tl-livebtn:hover:not(:disabled) {
		background: var(--km-glass-share-lift);
		border-color: var(--km-tint-38);
	}
	.tl-livebtn.live {
		color: var(--km-live);
		border-color: var(--km-wash-live-55);
		background: var(--km-glass-share-hover);
	}
	.tl-livebtn:disabled {
		cursor: default;
		color: var(--km-glass-text-50);
	}

	/* Follow toggle: icon-only, so a fourth control fits the bar. Box model, height and
	   padding come from .tl-livebtn — only the icon width is tightened here. Lights up
	   green like the other "engaged" states when the camera is chasing the device. */
	.followbtn {
		padding-left: 7px;
		padding-right: 7px;
	}
	.followbtn svg {
		width: 15px;
		height: 15px;
		fill: currentColor;
	}
	.followbtn.live {
		box-shadow: 0 0 0 1px var(--km-wash-live-50);
	}

	/* Touch: on a phone the play bar was a row of 11px/20px-tall buttons squeezed
	   against the stamps and the viewport edge. Give the scrub track a real grab
	   height, and drop the transport controls onto their own full-width row of
	   44px targets (the usual minimum touch size). */
	@media (max-width: 640px) {
		.timeline {
			padding: 10px 12px calc(12px + env(safe-area-inset-bottom, 0px));
		}
		.tl-track {
			height: 14px;
		}
		.tl-track::before {
			top: -16px;
			bottom: -16px; /* ~46px grab target for a thumb */
		}
		.tl-head {
			width: 22px;
			height: 22px;
			margin-left: -11px;
		}
		.tl-labels {
			row-gap: 10px;
			margin-top: 8px;
			font-size: 12px;
		}
		.tl-btns {
			flex-basis: 100%; /* → wraps below the stamps, as its own row */
			gap: 10px;
		}
		.tl-livebtn {
			flex: 1 1 0;
			min-height: 44px;
			padding: 0 8px;
			font-size: 13px;
			line-height: 1.2;
			white-space: nowrap; /* "back to LIVE" was breaking across two lines */
			border-radius: 10px;
			background: var(--km-tint-15);
		}
		/* The speed chip and the follow icon are narrow — don't let either take an equal
		   share of the row; the two text buttons get the rest. */
		.tl-btns .tl-livebtn:nth-child(2) {
			flex: 0 0 60px;
		}
		.tl-btns .followbtn {
			flex: 0 0 52px;
		}
		.followbtn svg {
			width: 18px;
			height: 18px;
		}
	}
</style>
