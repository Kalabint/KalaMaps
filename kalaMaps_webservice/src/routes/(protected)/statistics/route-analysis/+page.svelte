<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import { browser } from '$app/environment';
	import { get } from 'svelte/store';
	import { page } from '$app/stores';
	import { scaleLinear } from 'd3-scale';
	import {
		STATS_TOOLS,
		lastStatsTool,
		rememberStatsTool,
		statsMenuRequest
	} from '$lib/components/stats/tools';
	import { getInitialViewState } from '$lib/utils/viewStateUrl';
	import MapWorkspace from '$lib/components/map/MapWorkspace.svelte';
	import { isMobile, pointRouteMode, routingMode } from '$lib/stores/ui';
	import { urlSlice } from '$lib/utils/urlState';
	import {
		LiveData,
		followDevice,
		liveBridge,
		routeInfo,
		routeEndpoints
	} from '$lib/stores/shared';
	import {
		clearPointRoute,
		pointRoutePath,
		pointRouteStats,
		selectPointRoute
	} from '$lib/stores/pointRoute';
	import { openTRCWebSocket } from '$lib/utils/live/traccar_ws';
	import { createFlyBy } from '$lib/utils/flybyEngine';
	import { trackLineLayers } from '$lib/utils/trackLine';
	import { decimateIdx, OFF_CORRIDOR_M } from '$lib/utils/flybyCorridor';
	import { analysisCursor, kmAtTs } from '$lib/stores/analysisCursor';
	import { deviceRefKey, parseDeviceRefKey, type DeviceRef } from '$lib/deviceRef';
	import { showDisabledDevices } from '$lib/stores/ui';
	import { USER_PREFS_DEFAULTS } from '$lib/userPrefs';
	import type { FrontendDevice } from '../../layout-helpers';
	import { cumulativeKm, pointAtKm } from '$lib/utils/routeGeometry';
	import { fetchRouteStatsChunked } from '$lib/utils/routeStatsChunked';
	import {
		buildFoldGrid,
		gaussianSmoothMasked,
		type SpeedPositionRow,
		type FoldPositionRow
	} from '$lib/components/stats/routeChart';
	import FlyByPanel from '$lib/components/stats/FlyByPanel.svelte';
	import PointRoutePanel from '$lib/components/map/PointRoutePanel.svelte';
	import DatePanel from '$lib/components/map/DatePanel.svelte';
	import {
		bakeStrip,
		buildCorridor,
		sectionsFromProfile,
		SPEED_EDGES
	} from '$lib/components/stats/flyby';
	import type { SessionUser } from '$lib/types';

	interface SpeedResponse {
		mode: 'speed';
		edges: number[];
		n_floor: number;
		cells_total: number;
		cells_matched: number;
		positions: SpeedPositionRow[];
	}
	interface FoldResponse {
		mode: 'fold';
		bin_s: number;
		n_bins: number;
		min_kmh: number;
		cells_total: number;
		cells_matched: number;
		positions: FoldPositionRow[];
	}
	type RouteStatsResponse = SpeedResponse | FoldResponse;

	interface PageData {
		user: SessionUser;
		mapDefaults: { latitude: number; longitude: number; zoom: number };
		authorizedDevices?: FrontendDevice[];
		serverNames?: Record<string, string>;
	}
	export let data: PageData;

	// ── The device list, the same one the map sidebar shows ──────────────────────
	// MapWorkspace renders it; this page only supplies the list. Its row click
	// writes followDevice, which is what the live source reads, so picking a
	// device here and picking one on the map are the same act. Filtering matches
	// the map page's, because the pref is about the viewer, not about the page.
	// The dates belong to the workspace's date panel.
	let t_start: Date = new Date(new Date().getFullYear() - 1, 0, 1);
	let t_end: Date = new Date();
	$: hideDisabledPref = (data.user?.prefs ?? USER_PREFS_DEFAULTS).hideDisabledDevices;
	$: visibleDevices = (data.authorizedDevices ?? []).filter(
		(d) => !hideDisabledPref || $showDisabledDevices || !d.disabled
	);
	$: disabledCount = hideDisabledPref
		? (data.authorizedDevices ?? []).filter((d) => d.disabled).length
		: 0;

	// ── Tool menu (see stats/tools.ts) ───────────────────────────────────────────
	const TOOL = STATS_TOOLS.find((t) => t.href === '/statistics/route-analysis')!;
	let menuOpen = false;
	if (browser) {
		menuOpen = lastStatsTool() === null;
		rememberStatsTool(TOOL.href);
	}
	// Bottom-nav "Statistics" while already here = TOGGLE the tool sheet.
	$: if (browser && $statsMenuRequest > 0) {
		menuOpen = !menuOpen;
		statsMenuRequest.set(0);
	}

	// ── State ────────────────────────────────────────────────────────────────────
	const HOURS = Array.from({ length: 24 }, (_, i) => i);
	const CHART_ML = 40; // chart plot margins, shared by drawChart and the hover map
	const CHART_MR = 8;

	let mode: 'speed' | 'fold' = 'speed';
	let hour: number | null = null; // speed mode only; null = all-time
	let smooth = true; // speed mode: POC's gaussian display smoothing (masked)
	let hoverKm: number | null = null; // chart hover -> map marker + chart guide
	let stats: RouteStatsResponse | null = null;
	let statsLoading = false;
	let statsError: string | null = null;

	// ── Map ──────────────────────────────────────────────────────────────────────
	// Same camera-continuity rule as travel-time: last in-session view wins over
	// the configured default (no ViewportManager — this page only inherits).
	const initialViewState = getInitialViewState({
		longitude: data.mapDefaults.longitude,
		latitude: data.mapDefaults.latitude,
		zoom: data.mapDefaults.zoom,
		pitch: 0,
		bearing: 0
	});

	// ── Where the corridor comes from ────────────────────────────────────────────
	//   planned  the map page's planner and its stores (routeLayerData / routeInfo /
	//            routeEndpoints); RouteInfoPanel edits it.
	//   trip     a recorded trip: a clicked point of the shown device, or
	//            ?device=&from=&to= as trip-replay's link emits.
	//   live     the followed device, corridor windowed on it (the fly-by).
	type SourceKind = 'trip' | 'live' | 'planned';

	// ── Selection: the filter bar ────────────────────────────────────────────────
	// Pick first, then Show. A device shows its points over the period and a click
	// on one loads that trip; 'live' follows the device instead. A route is
	// planned by clicking start and end, so it has nothing to Show.
	// Device mode: live (follow it now) or a date range, picked in the app's
	// DatePanel, which opens under the bar from the range itself, and applied on
	// Show. Default: the last 12 months.
	let live = false;
	let dateOpen = false;
	let rangeBtn: HTMLButtonElement | undefined;
	let datePop: HTMLDivElement | undefined;
	/** DatePanel width; the popover's left edge follows the range, kept inside the bar. */
	const DATE_POP_W = 300;
	let datePopLeft = 0;

	function toggleDate() {
		dateOpen = !dateOpen;
		if (!dateOpen || !rangeBtn) return;
		const barW = (rangeBtn.offsetParent as HTMLElement | null)?.clientWidth ?? DATE_POP_W;
		datePopLeft = Math.max(8, Math.min(rangeBtn.offsetLeft, barW - DATE_POP_W - 8));
	}

	function closeDateOutside(e: PointerEvent) {
		const t = e.target as Node;
		if (!dateOpen || datePop?.contains(t) || rangeBtn?.contains(t)) return;
		// DateInput's calendar is fixed-positioned but lives inside the panel.
		if ((t as HTMLElement).closest?.('.date-picker-calendar-container, .picker')) return;
		dateOpen = false;
	}
	let dEnd = new Date();
	let dStart = new Date(dEnd.getFullYear() - 1, dEnd.getMonth(), dEnd.getDate());
	let src: 'device' | 'route' = 'device';
	let devKey = '';
	let applied: { devKey: string; live: boolean; from: number; to: number } | null = null;
	// Phone: the bar folds to one line once a selection is shown.
	let filtersOpen = true;
	$: appliedRef = applied ? parseDeviceRefKey(applied.devKey) : null;
	$: trackDevices = appliedRef && applied && !applied.live ? [appliedRef as DeviceRef] : [];
	$: dirty =
		!applied ||
		applied.devKey !== devKey ||
		applied.live !== live ||
		(!live && (applied.from !== dStart.getTime() || applied.to !== dEnd.getTime()));
	/** dd.mm.yyyy, local. */
	function day(d: Date): string {
		const p = (n: number) => String(n).padStart(2, '0');
		return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()}`;
	}
	$: rangeLabel = `${day(dStart)} – ${day(dEnd)}`;

	function show(write = true): void {
		const ref = parseDeviceRefKey(devKey);
		if (!ref) return;
		if (applied?.devKey !== devKey) clearPointRoute();
		applied = { devKey, live, from: dStart.getTime(), to: dEnd.getTime() };
		filtersOpen = false;
		if (live) {
			pointRouteMode.set(false);
			followDevice.set(ref.deviceId);
		} else {
			followDevice.set(null);
			t_start = new Date(dStart);
			t_end = new Date(dEnd);
			pointRouteMode.set(true);
		}
		if (write) writeUrl();
	}

	function setSrc(next: 'device' | 'route', write = true): void {
		src = next;
		routingMode.set(next === 'route');
		if (next === 'route' || !applied?.live) followDevice.set(null);
		if (next === 'route') pointRouteMode.set(false);
		else if (applied && !applied.live) pointRouteMode.set(true);
		if (write) writeUrl();
	}

	const analysisUrl = urlSlice('analysis');
	const tripUrl = urlSlice('trip');
	// Until mount has read the link, writing would erase it.
	let mounted = false;
	function writeUrl(): void {
		if (!mounted) return;
		const t = src === 'device' ? get(pointRouteStats) : null;
		// A loaded trip names its device; `dev` is read back from it.
		analysisUrl.write({
			src,
			dev: t ? null : applied?.devKey,
			period: !applied
				? null
				: applied.live
					? 'live'
					: `${new Date(applied.from).toISOString()}/${new Date(applied.to).toISOString()}`
		});
		tripUrl.write({
			device: t ? deviceRefKey({ serverId: t.serverId, deviceId: t.deviceId }) : null,
			from: t ? new Date(t.from).toISOString() : null,
			to: t ? new Date(t.to).toISOString() : null
		});
	}
	// A loaded trip is part of the link, so it can be sent and reopened.
	$: if ($pointRouteStats !== undefined) writeUrl();

	const fly = createFlyBy();
	const flyStatus = fly.status;
	let flyDevice: number | null = null;
	// Window is the fly-by's own: Follow pins the device mid-chart, Section frames
	// the stretch it is on. A source with no cursor can only be Whole.
	let windowMode: 'section' | 'follow' | 'whole' = 'follow';

	const SOURCE_NAME: Record<SourceKind, string> = {
		trip: 'Trip',
		live: 'Device',
		planned: 'Route'
	};
	// The socket names a device only in a `devices` frame, which Traccar sends on a
	// status change, so most ids never arrive with one; the (protected) layout has
	// already fetched the names this user may see.
	$: liveLabel =
		($followDevice !== null
			? (data.authorizedDevices?.find((d) => d.id === $followDevice)?.name ??
				$LiveData.devices?.[$followDevice]?.name)
			: null) ?? SOURCE_NAME.live;

	// A trip thinned once, into the three views of it this page needs: the geometry
	// to price and draw, the time->distance map a driven cursor needs, and the
	// speed trace to lay over the corridor. One thinning, so they cannot disagree.
	$: trip =
		$pointRoutePath.length > 1
			? (() => {
					const pts = $pointRoutePath;
					const all = pts.map((p) => [p.lng, p.lat] as [number, number]);
					// Finer than COORD_STEP_M buys no extra cells, and a full-detail trip
					// is thousands of fixes: a payload for nothing.
					const keep = decimateIdx(all);
					const coords = keep.map((i) => all[i]);
					const cum = cumulativeKm(coords);
					return {
						coords,
						cum,
						timeline: keep.map((i, k) => ({ ts: pts[i].ts, km: cum[k] })),
						trail: keep.map((i, k) => ({ km: cum[k], kmh: pts[i].speed }))
					};
				})()
			: null;
	$: tripCoords = trip?.coords ?? null;
	$: source = (
		src === 'route'
			? $routeInfo.length > 0
				? 'planned'
				: null
			: applied?.live
				? $followDevice !== null
					? 'live'
					: null
				: tripCoords
					? 'trip'
					: null
	) as SourceKind | null;

	let seenEndpointKey = '';
	$: seenEndpointKey = $routeEndpoints
		? `${$routeEndpoints.start.join(',')}|${$routeEndpoints.end.join(',')}`
		: '';

	// The live source is the only one that needs feeding; the other two are stores
	// that already hold their whole answer.
	$: if (browser && source === 'live' && $followDevice !== flyDevice) {
		flyDevice = $followDevice;
		fly.reset();
		seeded = false;
	}
	// The same 10 min of history the map's live dots start from, once it is here.
	let seeded = false;
	$: if (browser && source === 'live' && !seeded && flyDevice !== null && $liveBridge.length) {
		seeded = true;
		fly.seed($liveBridge.filter((p) => p.deviceId === flyDevice));
	}
	$: if (browser && source === 'live' && $LiveData && $followDevice !== null)
		fly.tick($LiveData.positions[$followDevice]);

	// The geometry under the chart, whichever source produced it. One array, so
	// the stats request, the map path and the chart-cursor marker cannot disagree.
	$: activeCoords =
		source === 'planned'
			? // routeInfo coords carry the render z-offset; the stats API wants [lon, lat]
				$routeInfo[0].coords.map((c) => [c[0], c[1]] as [number, number])
			: source === 'trip'
				? tripCoords
				: source === 'live'
					? $fly.coords.length > 1
						? $fly.coords
						: null
					: null;
	$: activeCum =
		source === 'trip' && trip ? trip.cum : activeCoords ? cumulativeKm(activeCoords) : null;
	$: route =
		activeCoords && activeCum
			? { coords: activeCoords, distanceKm: activeCum[activeCum.length - 1] }
			: null;

	// A new corridor invalidates the per-mode stats cache. The live source keeps
	// its own corridor (flybyEngine prices it on every rebuild), so it never goes
	// through the cache at all.
	let routeKey = '';
	$: {
		const k =
			source === 'planned'
				? `planned:${seenEndpointKey}`
				: source === 'trip' && $pointRouteStats
					? `trip:${$pointRouteStats.deviceId}:${$pointRouteStats.from}:${$pointRouteStats.to}`
					: '';
		if (k !== routeKey) {
			routeKey = k;
			abort?.abort();
			stats = null;
			statsError = null;
			statsCache.clear();
		}
	}

	// ── A trip named in the URL ──────────────────────────────────────────────────
	// Same three parameters trip-replay's deep link uses, so one link opens either
	// page. /extent resolves the trip around a timestamp rather than a window, so
	// the midpoint is what is asked for: a window spanning several trips analyses
	// the one in the middle of it.
	function linkedTrip(): { deviceId: number; serverId: string; atS: number } | null {
		const { device: key, from, to } = tripUrl.read(get(page).url);
		if (!key || !from || !to) return null;
		const ref = parseDeviceRefKey(key);
		if (!ref) return null;
		const t0 = Date.parse(from);
		const t1 = Date.parse(to);
		if (isNaN(t0) || isNaN(t1) || t1 <= t0) return null;
		return { deviceId: ref.deviceId, serverId: ref.serverId, atS: Math.round((t0 + t1) / 2000) };
	}

	// ── Stats fetch (cached per mode/hour; single request in flight) ─────────────
	const statsCache = new Map<string, RouteStatsResponse>();
	let inflight = false;
	let abort: AbortController | null = null;
	let progress: { done: number; total: number } | null = null;

	function statsKey(): string {
		return mode === 'speed' ? `speed:${hour ?? 'all'}` : 'fold';
	}

	async function requestStats(): Promise<void> {
		// The live source prices its own corridor on each rebuild; asking again here
		// would be a second /api/route-stats for the same geometry every 250 m.
		if (!route || source === 'live') return;
		const key = statsKey();
		const cached = statsCache.get(key);
		if (cached) {
			// Mode/hour switch back onto already-fetched params: instant.
			stats = cached;
			statsError = null;
			return;
		}
		if (inflight) return; // the completion path below reconciles moved params
		inflight = true;
		statsLoading = true;
		statsError = null;
		const reqRouteKey = routeKey;
		try {
			const params: { mode: string; hour?: number } = { mode };
			if (mode === 'speed' && hour !== null) params.hour = hour;
			abort = new AbortController();
			const live = () => reqRouteKey === routeKey && statsKey() === key;
			const payload = await fetchRouteStatsChunked(route.coords, activeCum!, params, {
				signal: abort.signal,
				onProgress: (done, total, merged) => {
					if (!live()) return;
					progress = { done, total };
					if (merged) stats = merged as unknown as RouteStatsResponse;
				}
			});
			if (reqRouteKey === routeKey) {
				statsCache.set(key, payload as unknown as RouteStatsResponse);
				if (statsKey() === key) stats = payload as unknown as RouteStatsResponse;
			}
		} catch (e) {
			if (e instanceof DOMException && e.name === 'AbortError') {
				// A newer route replaced this one; its own request takes over.
			} else if (reqRouteKey === routeKey && statsKey() === key) {
				statsError = e instanceof Error ? e.message : String(e);
				stats = null;
			}
		} finally {
			inflight = false;
			statsLoading = false;
			progress = null;
		}
		// Mode/hour or the route itself moved while in flight — go again.
		if (reqRouteKey !== routeKey || statsKey() !== key) requestStats();
	}

	$: if (browser && route && source !== 'live') {
		// Touch reactive deps so Svelte re-runs this block when they change.
		// eslint-disable-next-line @typescript-eslint/no-unused-expressions
		(mode, hour);
		requestStats();
	}

	// Chart <-> map linking: hovering the chart at a distance shows that point on
	// the geometry the chart was built from, whichever source that was
	// (routeGeometry.ts owns the interpolation math).
	$: hoverPoint =
		activeCoords && activeCum && hoverKm !== null
			? pointAtKm(activeCoords, activeCum, hoverKm)
			: null;

	function chartKmFromEvent(e: PointerEvent): number | null {
		if (!chartCanvas || !route) return null;
		const rect = chartCanvas.getBoundingClientRect();
		const plotW = rect.width - CHART_ML - CHART_MR;
		const px = e.clientX - rect.left - CHART_ML;
		if (plotW <= 0 || px < 0 || px > plotW) return null;
		return (px / plotW) * route.distanceKm;
	}

	// ── Speed mode: the fly-by's own renderer ────────────────────────────────────
	// This page and the fly-by drew the same picture from the same payload with two
	// copies of one ImageData loop. FlyByPanel IS this chart, so the copy here is
	// gone and the source is the only thing that separates the two views: a device
	// brings a cursor, a trail and a window that moves with it, a planned route or
	// a recorded trip brings the whole corridor at once.
	// The trip's own line needs no history: until route-stats answers, the
	// corridor is empty and the chart already draws the trip on it.
	$: tripTopKmh =
		source === 'trip' && trip ? trip.trail.reduce((m, p) => Math.max(m, p.kmh), 0) : 0;
	$: speedStats = stats && stats.mode === 'speed' ? stats : null;
	$: corridor =
		source === 'live'
			? $fly.corridor
			: route && mode === 'speed'
				? buildCorridor(
						speedStats?.positions ?? [],
						speedStats?.edges ?? SPEED_EDGES,
						route.distanceKm,
						undefined,
						tripTopKmh
					)
				: null;
	// The smoothing toggle applies to the corridor's grid, at the POC's sigmas.
	// Columns here are DEFAULT_COL_M (20 m) rather than routeKm/600, so sigmaCol=1
	// is a slightly tighter blur in metres than it was; the shape is unchanged.
	// The live corridor arrives already baked, strip and all.
	$: strip =
		source === 'live'
			? $fly.strip
			: corridor
				? bakeStrip(smooth ? gaussianSmoothMasked(corridor.grid, 0.5, 1.0) : corridor.grid)
				: null;
	$: sections =
		source === 'live'
			? $fly.sections
			: corridor
				? sectionsFromProfile(corridor.stats.p50, corridor.stats.n, corridor.colM)
				: [];
	// The cursor: a live device carries its own, a recorded trip takes one from
	// whoever is driving playback (analysisCursor, by timestamp), and otherwise
	// there is none and the window can only be the whole corridor (windowFor
	// returns [0, routeKm] for `whole`).
	$: drivenKm =
		source === 'trip' && trip && $analysisCursor && $pointRouteStats
			? $analysisCursor.deviceId === $pointRouteStats.deviceId
				? kmAtTs(trip.timeline, $analysisCursor.ts)
				: null
			: null;
	$: cursorKm = source === 'live' ? ($fly.corridor ? $fly.positionKm : null) : (drivenKm ?? null);
	$: cursorKmh =
		source === 'live'
			? $fly.speedKmh
			: drivenKm != null && trip
				? speedAtKm(trip.trail, drivenKm)
				: 0;
	$: panelTrail = source === 'live' ? $fly.trail : source === 'trip' && trip ? trip.trail : [];
	// Planned route: OSRM's speed per segment, placed at the segment's midpoint km.
	// activeCoords is routeInfo[0].coords, so segment i spans activeCum[i]..[i + 1].
	$: panelGapSpeed =
		source === 'planned' && activeCum && $routeInfo[0]?.speed_kmh?.length
			? $routeInfo[0].speed_kmh
					.slice(0, activeCum.length - 1)
					.map((kmh, i) => ({ km: (activeCum[i] + activeCum[i + 1]) / 2, kmh }))
			: [];
	$: hasCursor = cursorKm != null;
	$: sourceLabel = source === 'live' ? liveLabel : source ? SOURCE_NAME[source] : '';
	// Sections name the stretch a cursor is on; with nothing travelling the
	// corridor they are unlabelled lines, so they are not drawn.
	$: panelMode = hasCursor ? windowMode : 'whole';
	$: speedChart = !!corridor && (source === 'live' || mode === 'speed');
	$: foldChart = !speedChart && !!stats && stats.mode === 'fold';

	/** The trip's own speed at a distance, for the readout beside the cursor. */
	function speedAtKm(trail: { km: number; kmh: number }[], km: number): number {
		if (!trail.length) return 0;
		let best = trail[0];
		for (const p of trail) {
			if (p.km > km) break;
			best = p;
		}
		return best.kmh;
	}

	// ── Fold mode chart (canvas heatmap; all math in routeChart.ts) ──────────────
	let chartWrap: HTMLDivElement | null = null;
	let chartCanvas: HTMLCanvasElement | null = null;
	let resizeObs: ResizeObserver | null = null;
	let observedEl: HTMLElement | null = null;

	$: if (browser && chartWrap && chartWrap !== observedEl) {
		resizeObs?.disconnect();
		observedEl = chartWrap;
		resizeObs = new ResizeObserver(() => drawChart());
		resizeObs.observe(chartWrap);
	}

	$: if (browser && chartCanvas && stats) {
		// Touch `smooth`/`hoverKm` so toggle and hover re-render the chart.
		// eslint-disable-next-line @typescript-eslint/no-unused-expressions
		(smooth, hoverKm);
		drawChart();
	}

	onMount(() => {
		// A trip named in the URL is a deliberate arrival: load it before anything
		// else can claim the source.
		const q = analysisUrl.read(get(page).url);
		const linked = linkedTrip();
		const urlDev = linked ? deviceRefKey(linked) : q.dev;
		if (q.period === 'live') live = true;
		else if (q.period) {
			const [a, b] = q.period.split('/').map((v) => new Date(v));
			if (a && b && !isNaN(a.getTime()) && !isNaN(b.getTime())) {
				dStart = a;
				dEnd = b;
			}
		}
		if (urlDev && parseDeviceRefKey(urlDev)) {
			devKey = urlDev;
			show(false);
		} else if (visibleDevices.length) {
			devKey = deviceRefKey({
				serverId: visibleDevices[0].serverId,
				deviceId: visibleDevices[0].id
			});
		}
		setSrc(q.src === 'route' ? 'route' : 'device', false);
		if (linked) void selectPointRoute(linked.deviceId, linked.serverId, linked.atS);
		mounted = true;
		writeUrl();
		// The live source reads $LiveData, which is only fed while the socket is up.
		openTRCWebSocket();
	});

	onDestroy(() => {
		resizeObs?.disconnect();
		abort?.abort();
		fly.destroy();
		// followDevice is left as the page left it: set by 'Now (live)', cleared by
		// any other selection.
		if (browser) {
			routingMode.set(false);
			pointRouteMode.set(false);
		}
	});

	function drawChart() {
		// Fold only. Speed goes through FlyByPanel above.
		if (!chartCanvas || !chartWrap || !stats || stats.mode !== 'fold' || !route) return;
		const ctx = chartCanvas.getContext('2d');
		if (!ctx) return;

		const cssW = chartWrap.clientWidth || 300;
		const cssH = chartWrap.clientHeight || 260;
		const dpr = window.devicePixelRatio || 1;
		chartCanvas.width = Math.round(cssW * dpr);
		chartCanvas.height = Math.round(cssH * dpr);
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

		// Thin hand-drawn axis margins around the heatmap plot area.
		const mL = CHART_ML;
		const mR = CHART_MR;
		const mT = 6;
		const mB = 30;
		const plotW = Math.max(10, cssW - mL - mR);
		const plotH = cssH - mT - mB;

		ctx.fillStyle = '#1e1e1e';
		ctx.fillRect(0, 0, cssW, cssH);

		const routeKm = route.distanceKm;
		// Fold stays raw: the POC only smoothed the speed grid. The bake (row flip,
		// turbo, background for an empty bin) is bakeStrip, shared with the fly-by.
		const grid = buildFoldGrid(stats.positions, stats.n_bins, routeKm);
		const off = bakeStrip(grid);
		// Upscaling: crisp cell blocks; downscaling: average so rows aren't dropped.
		ctx.imageSmoothingEnabled = plotW < grid.nCols || plotH < grid.nRows;
		ctx.drawImage(off, mL, mT, plotW, plotH);
		ctx.imageSmoothingEnabled = true;

		// Axes: ~5 ticks each (d3-scale for the tick math only).
		const yMax = 60;
		const x = scaleLinear()
			.domain([0, routeKm])
			.range([mL, mL + plotW]);
		const y = scaleLinear()
			.domain([0, yMax])
			.range([mT + plotH, mT]);
		ctx.fillStyle = '#9e9e9e';
		ctx.strokeStyle = '#9e9e9e';
		ctx.lineWidth = 1;
		ctx.font = '10px sans-serif';

		ctx.textAlign = 'center';
		ctx.textBaseline = 'top';
		for (const t of x.ticks(5)) {
			const px = x(t);
			ctx.beginPath();
			ctx.moveTo(px, mT + plotH);
			ctx.lineTo(px, mT + plotH + 3);
			ctx.stroke();
			ctx.fillText(String(t), px, mT + plotH + 5);
		}
		ctx.font = '11px sans-serif';
		ctx.fillText('km', mL + plotW / 2, mT + plotH + 17);

		ctx.font = '10px sans-serif';
		ctx.textAlign = 'right';
		ctx.textBaseline = 'middle';
		for (const t of y.ticks(5)) {
			const py = y(t);
			ctx.beginPath();
			ctx.moveTo(mL - 3, py);
			ctx.lineTo(mL, py);
			ctx.stroke();
			ctx.fillText(String(t), mL - 5, py);
		}
		ctx.save();
		ctx.translate(10, mT + plotH / 2);
		ctx.rotate(-Math.PI / 2);
		ctx.font = '11px sans-serif';
		ctx.textAlign = 'center';
		ctx.fillText('min of hour', 0, 0);
		ctx.restore();

		// Hover guide: vertical line + km label at the hovered distance.
		if (hoverKm !== null) {
			const gx = x(Math.min(hoverKm, routeKm));
			ctx.strokeStyle = 'rgba(255,255,255,0.85)';
			ctx.beginPath();
			ctx.moveTo(gx, mT);
			ctx.lineTo(gx, mT + plotH);
			ctx.stroke();
			ctx.fillStyle = '#fff';
			ctx.font = '10px sans-serif';
			ctx.textAlign = gx > mL + plotW - 40 ? 'right' : 'left';
			ctx.textBaseline = 'top';
			ctx.fillText(`${hoverKm.toFixed(1)} km`, gx + (gx > mL + plotW - 40 ? -4 : 4), mT + 2);
		}
	}

	// ── DeckGL layers ────────────────────────────────────────────────────────────
	// The planned route and the trip are MapWorkspace groups: both come from the
	// same stores /map draws them from ($routeLayerData, $pointRoutePath), so this
	// page declares them instead of drawing a second, flatter copy.
	//
	// What IS this page's own: the live fly-by corridor, which is geometry the
	// engine holds and nothing else has, and the two cursors. The cursors are the
	// point of the page, tying a place in the chart to a place on the map.
	$: cursorPoint =
		activeCoords && activeCum && cursorKm != null
			? pointAtKm(activeCoords, activeCum, cursorKm)
			: null;
	// The trip line's own vertices sit at z=1, so a marker at ground level loses
	// the depth test to it whatever the layer order says.
	const MARKER_Z = 2;
	$: deckLayerConfigs = [
		// The live trail in the track line's own speed colours, up to the device.
		// The part ahead is the map's prediction layer.
		...(source === 'live' && activeCoords && $fly.corridor
			? (() => {
					// Up to the cursor, not to where the corridor was built: fixes since
					// then snap forward along it.
					const upTo = $fly.positionKm * 1000;
					const behind = activeCoords.filter((_, i) => $fly.cumM[i] <= upTo);
					if (behind.length < 2) return [];
					return trackLineLayers({
						idPrefix: 'flyby-trail',
						casingPath: behind.map((c) => [c[0], c[1]]),
						segments: behind.slice(1).map((c, i) => ({
							idx: i,
							path: [behind[i], c] as number[][],
							speed: speedAtKm($fly.trail, $fly.cumM[i + 1] / 1000)
						}))
					});
				})()
			: []),
		...(cursorPoint
			? [
					{
						id: 'route-cursor-marker',
						type: 'ScatterplotLayer',
						data: [{ position: [cursorPoint[0], cursorPoint[1], MARKER_Z] }],
						getPosition: (d: { position: [number, number, number] }) => d.position,
						// Amber, not the old [255,70,70]: that was the live path's own
						// [255,80,80]. 13 px radius against a path capped at 10 px wide.
						getFillColor: [255, 196, 0, 255],
						getLineColor: [20, 20, 20, 255],
						lineWidthMinPixels: 3,
						stroked: true,
						radiusMinPixels: 13,
						radiusMaxPixels: 13,
						pickable: false
					}
				]
			: []),
		...(hoverPoint
			? [
					{
						id: 'route-hover-marker',
						type: 'ScatterplotLayer',
						data: [{ position: [hoverPoint[0], hoverPoint[1], MARKER_Z] }],
						getPosition: (d: { position: [number, number, number] }) => d.position,
						getFillColor: [255, 255, 255, 255],
						getLineColor: [20, 20, 20, 255],
						lineWidthMinPixels: 3,
						stroked: true,
						// Under the driven cursor's 13 so both read when they coincide.
						radiusMinPixels: 11,
						radiusMaxPixels: 11,
						pickable: false
					}
				]
			: [])
	];
</script>

<svelte:head>
	<title>KalaMaps - Statistics · Route analysis</title>
</svelte:head>

<svelte:window
	on:pointerdown={closeDateOutside}
	on:keydown={(e) => e.key === 'Escape' && (dateOpen = false)}
/>

<MapWorkspace
	devices={visibleDevices}
	serverNames={data.serverNames ?? {}}
	prefs={data.user?.prefs ?? USER_PREFS_DEFAULTS}
	{disabledCount}
	bind:t_start
	bind:t_end
	{initialViewState}
	layerConfigs={deckLayerConfigs}
	layers={{ tracks: 'auto', plannedRoute: src === 'route' }}
	{trackDevices}
	statsMenuHref={TOOL.href}
	bind:statsMenuOpen={menuOpen}
	statsBusy={source !== null}
	dock={source ? chartDock : undefined}
	filters={filterBar}
	statsPanel={controlPanel}
	filterSummary={src === 'device' && applied ? filterSummary : undefined}
	bind:filtersOpen
/>

{#snippet filterBar()}
	<div class="seg">
		<button class="btn" class:active={src === 'device'} on:click={() => setSrc('device')}
			>Device</button
		>
		<button class="btn" class:active={src === 'route'} on:click={() => setSrc('route')}
			>Route</button
		>
	</div>
	{#if src === 'device'}
		<label class="fld">
			<select bind:value={devKey} aria-label="Device">
				{#each visibleDevices as d (deviceRefKey({ serverId: d.serverId, deviceId: d.id }))}
					<option value={deviceRefKey({ serverId: d.serverId, deviceId: d.id })}>{d.name}</option>
				{/each}
			</select>
		</label>
		<div class="seg">
			<button class="btn" class:active={live} on:click={() => (live = true)}>Live</button>
			<button class="btn" class:active={!live} on:click={() => (live = false)}>Date</button>
		</div>
		{#if !live}
			<button
				class="range"
				class:open={dateOpen}
				title="Choose the dates"
				bind:this={rangeBtn}
				on:click={toggleDate}>{rangeLabel}</button
			>
			{#if dateOpen}
				<div class="date-pop" style:left="{datePopLeft}px" bind:this={datePop}>
					<DatePanel bind:t_start={dStart} bind:t_end={dEnd} inline />
				</div>
			{/if}
		{/if}
		<button
			class="btn show"
			disabled={!dirty || !devKey}
			on:click={() => ((dateOpen = false), show())}>Show</button
		>
		{#if applied && !applied.live && !trip}
			<span class="fhint">Click a point of the track to analyse its trip.</span>
		{/if}
	{:else if !$routeInfo.length}
		<span class="fhint">Click the map to set the start, then the end.</span>
	{/if}
{/snippet}

{#snippet filterSummary()}
	{visibleDevices.find(
		(d) => deviceRefKey({ serverId: d.serverId, deviceId: d.id }) === applied?.devKey
	)?.name ?? ''} · {applied?.live
		? 'Now (live)'
		: applied
			? `${day(new Date(applied.from))} – ${day(new Date(applied.to))}`
			: ''}
{/snippet}

{#snippet controlPanel()}
	<div class="cp">
		{#if src === 'device'}<PointRoutePanel devices={visibleDevices} inline />{/if}
		<div class="seg">
			<button class="btn" class:active={src === 'device'} on:click={() => setSrc('device')}
				>Device</button
			>
			<button class="btn" class:active={src === 'route'} on:click={() => setSrc('route')}
				>Route</button
			>
		</div>
		{#if src === 'device'}
			<label class="fld">
				<span>Device</span>
				<select bind:value={devKey}>
					{#each visibleDevices as d (deviceRefKey({ serverId: d.serverId, deviceId: d.id }))}
						<option value={deviceRefKey({ serverId: d.serverId, deviceId: d.id })}>{d.name}</option>
					{/each}
				</select>
			</label>
			<div class="seg">
				<button class="btn" class:active={live} on:click={() => (live = true)}>Live</button>
				<button class="btn" class:active={!live} on:click={() => (live = false)}>Date</button>
			</div>
			{#if !live}
				<DatePanel bind:t_start={dStart} bind:t_end={dEnd} inline />
			{/if}
			<button class="btn show" disabled={!dirty || !devKey} on:click={() => show()}>Show</button>
			{#if applied && !applied.live && !trip}
				<span class="fhint">Click a point of the track to analyse its trip.</span>
			{/if}
		{:else if !$routeInfo.length}
			<span class="fhint">Click the map to set the start, then the end.</span>
		{/if}
	</div>
{/snippet}

{#snippet charts(inDock: boolean)}
	{#if speedChart}
		<!-- positionKm null: nothing is on this corridor, so no marker, no shading
		     and no section lit. bind:hoverKm keeps the map marker linked to the chart. -->
		<div class:dock-chart={inDock}>
			<FlyByPanel
				{corridor}
				{strip}
				sections={hasCursor ? sections : []}
				positionKm={cursorKm}
				speedKmh={cursorKmh}
				trail={panelTrail}
				gapSpeed={panelGapSpeed}
				predictionFromKm={source === 'live' ? $fly.predictionFromKm : null}
				mode={panelMode}
				bind:hoverKm
				fill={inDock}
				{routeKey}
			/>
		</div>
	{:else if foldChart}
		<div
			class="chart-wrap"
			class:dock-chart={inDock}
			style:height={inDock ? undefined : '260px'}
			bind:this={chartWrap}
		>
			<canvas
				bind:this={chartCanvas}
				class="chart-canvas"
				on:pointermove={(e) => (hoverKm = chartKmFromEvent(e))}
				on:pointerleave={() => (hoverKm = null)}
			></canvas>
		</div>
	{/if}
{/snippet}

{#snippet chartDock()}
	<!-- Mobile has no rail: the trip rides in the band. -->
	{#if $isMobile && src === 'device'}
		<PointRoutePanel devices={visibleDevices} compact />
	{/if}
	<div class="dock-bar" class:compact={$isMobile}>
		{#if !($isMobile && src === 'device' && $pointRouteStats)}
			<span class="dock-title"
				>{sourceLabel}{route ? ` · ${route.distanceKm.toFixed(1)} km` : ''}</span
			>
		{/if}
		{#if source !== 'live'}
			<!-- The live corridor is priced by the fly-by's own rebuild, speed mode only. -->
			<div class="btn-group">
				<button
					class="btn"
					class:active={mode === 'speed'}
					on:click={() => (mode = 'speed')}
					title="Speed distribution per position along the route"
					>{$isMobile ? 'Speed' : 'Speed × distance'}</button
				>
				<button
					class="btn"
					class:active={mode === 'fold'}
					on:click={() => (mode = 'fold')}
					title="When within the hour traffic passes each position (15 s bins)"
					>{$isMobile ? 'Minute' : 'Minute-of-hour'}</button
				>
			</div>
			{#if mode === 'speed'}
				<select class="hour-select" bind:value={hour} title="Hour filter">
					<option value={null}>All hours</option>
					{#each HOURS as h (h)}
						<option value={h}>{String(h).padStart(2, '0')}:00</option>
					{/each}
				</select>
				<button
					class="btn"
					class:active={smooth}
					on:click={() => (smooth = !smooth)}
					title="Gaussian display smoothing (data gaps stay unsmoothed)"
					>{$isMobile ? 'Smooth' : `Smooth ${smooth ? 'on' : 'off'}`}</button
				>
			{/if}
		{/if}
		{#if hasCursor}
			<div class="btn-group">
				<button
					class="btn"
					class:active={windowMode === 'section'}
					on:click={() => (windowMode = 'section')}
					title="Frame the stretch the device is on">Section</button
				>
				<button
					class="btn"
					class:active={windowMode === 'follow'}
					on:click={() => (windowMode = 'follow')}
					title="Pin the device mid-chart and move the corridor under it">Follow</button
				>
				<button
					class="btn"
					class:active={windowMode === 'whole'}
					on:click={() => (windowMode = 'whole')}
					title="The whole corridor at once">Whole</button
				>
			</div>
		{/if}
		<div class="dock-status">
			{#if source === 'live'}
				{#if $fly.error}
					<div class="status-error">{$fly.error}</div>
				{:else if $fly.corridor}
					<div class="status-ok">
						<span>{$fly.cellsMatched} of {$fly.cellsTotal} cells have data</span>
						<span class="muted">{$fly.corridor.routeKm.toFixed(1)} km</span>
						{#if $flyStatus.offRouteM > OFF_CORRIDOR_M}
							<span class="status-error"
								>{$flyStatus.offRouteM.toFixed(0)} m off corridor, rebuilding it</span
							>
						{:else if $flyStatus.building}
							<span class="muted">rebuilding</span>
						{/if}
					</div>
				{:else}
					<div class="status-row">
						<span class="spinner"></span>
						<span class="status-text">Waiting for fixes…</span>
					</div>
				{/if}
			{:else if statsLoading}
				<div class="status-row">
					<span class="status-text"
						>Loading {progress ? `${progress.done} of ${progress.total}` : ''}</span
					>
					<div class="bar">
						<div
							class="bar-fill"
							style:width="{progress ? (100 * progress.done) / progress.total : 0}%"
						></div>
					</div>
				</div>
			{:else if statsError}
				<div class="status-error">{statsError}</div>
			{:else if stats}
				<div class="status-ok">
					<span>{stats.cells_matched} of {stats.cells_total} cells have data</span>
					{#if route}
						<span class="muted">{route.distanceKm.toFixed(1)} km</span>
					{/if}
				</div>
			{/if}
		</div>
	</div>
	{@render charts(true)}
{/snippet}

<style>
	/* ── Filter bar (StatsFrame) ── */
	.seg .btn,
	.dock-bar .btn {
		flex: 0 0 auto;
		padding: 6px 14px;
	}
	.range {
		box-sizing: border-box;
		height: 32px;
		padding: 0 2px;
		background: none;
		border: none;
		border-bottom: 1px dashed #666;
		font-size: 13px;
		color: #ddd;
		cursor: pointer;
	}
	.range:hover,
	.range.open {
		color: #fff;
		border-bottom-color: #4a90e2;
	}
	.date-pop {
		position: absolute;
		top: calc(100% + 4px);
		width: min(300px, calc(100% - 16px));
		max-height: calc(100vh - 140px);
		overflow-y: auto;
		border-radius: 4px;
		box-shadow: 0 4px 16px rgba(0, 0, 0, 0.5);
	}
	.cp {
		display: flex;
		flex-direction: column;
		gap: 12px;
		padding: 14px;
	}
	.cp .seg .btn {
		flex: 1 1 0;
	}
	.cp .fld select {
		width: 100%;
	}
	.cp .show {
		position: sticky;
		bottom: 0;
		z-index: 20;
		box-shadow: 0 6px 0 6px #1e1e1e;
	}
	.cp .fhint {
		padding: 0;
	}
	.btn.show {
		flex: 0 0 auto;
		padding: 6px 26px;
		font-weight: 600;
	}
	.btn.show:not(:disabled) {
		background: #4a90e2;
		border-color: #4a90e2;
		color: #fff;
	}
	/* ── Chart band (MapWorkspace dock) ── */
	.dock-bar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px 12px;
		margin-bottom: 6px;
	}
	.dock-bar.compact {
		gap: 6px 8px;
	}
	.dock-bar.compact .btn {
		padding: 4px 8px;
		font-size: 11px;
	}
	.dock-bar.compact .dock-status {
		min-width: 0;
		font-size: 11px;
	}
	.dock-bar .hour-select {
		width: auto;
	}
	.dock-title {
		font-size: 12px;
		color: #aaa;
	}
	.dock-status {
		margin-left: auto;
		min-width: 220px;
	}
	.dock-chart {
		flex: 1 1 auto;
		min-height: 0;
		display: flex;
		flex-direction: column;
	}

	/* ── Controls ── */

	.btn-group {
		display: flex;
		gap: 4px;
	}
	.btn {
		flex: 1;
		padding: 4px 0;
		background: #2a2a2a;
		color: #ccc;
		border: 1px solid #444;
		border-radius: 4px;
		cursor: pointer;
		font-size: 12px;
		transition: background 0.15s;
	}
	.btn.active {
		background: #4a90e2;
		color: #fff;
		border-color: #4a90e2;
	}
	.btn:hover:not(.active):not(:disabled) {
		background: #333;
	}
	.btn:disabled {
		color: #666;
		cursor: default;
	}

	.hour-select {
		width: 100%;
		padding: 4px 6px;
		background: #2a2a2a;
		color: #ccc;
		border: 1px solid #444;
		border-radius: 4px;
		font-size: 12px;
		cursor: pointer;
	}

	/* ── Chart ── */
	.chart-wrap {
		width: 100%;
	}
	.chart-canvas {
		display: block;
		width: 100%;
		height: 100%;
		border-radius: 4px;
		background: #1e1e1e;
	}

	/* ── Status ── */
	.status-row {
		display: flex;
		align-items: center;
		gap: 8px;
		font-size: 12px;
		color: #aaa;
	}
	.spinner {
		display: inline-block;
		width: 12px;
		height: 12px;
		border: 2px solid #555;
		border-top-color: #4a90e2;
		border-radius: 50%;
		animation: spin 0.7s linear infinite;
	}
	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}

	.bar {
		flex: 1 1 auto;
		height: 6px;
		min-width: 120px;
		background: #2a2a2a;
		border-radius: 3px;
		overflow: hidden;
	}
	.bar-fill {
		height: 100%;
		background: #4a90e2;
		transition: width 0.2s;
	}
	.status-ok {
		display: flex;
		justify-content: space-between;
		font-size: 12px;
		color: #ccc;
	}
	.muted {
		color: #666;
	}

	.status-error {
		font-size: 12px;
		color: #f87171;
	}
</style>
