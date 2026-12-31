<script lang="ts">
	import { brightMode, cssColour, themeVersion } from '$lib/theme';
	import { onMount, onDestroy } from 'svelte';
	import { browser } from '$app/environment';
	import { get } from 'svelte/store';
	import { page } from '$app/stores';
	import { scaleLinear } from 'd3-scale';
	import {
		INSIGHTS_TOOLS,
		insightsMenuOnArrival,
		rememberInsightsTool,
		insightsMenuRequest
	} from '$lib/components/insights/tools';
	import { getInitialViewState } from '$lib/utils/viewStateUrl';
	import MapWorkspace from '$lib/components/map/MapWorkspace.svelte';
	import { isMobile, pointRouteMode, routingMode } from '$lib/stores/ui';
	import { formatPeriod, linkedTrip, parsePeriod, urlSlice } from '$lib/utils/urlState';
	import {
		LiveData,
		followDevice,
		followPoint,
		routeInfo,
		routeEndpoints
	} from '$lib/stores/shared';
	import {
		clearPointRoute,
		createDriveFramer,
		pointRoutePath,
		pointRouteStats,
		pointRouteLoading,
		pointRouteError,
		selectPointRoute,
		type PointRouteStats
	} from '$lib/stores/pointRoute';
	import { openTRCWebSocket } from '$lib/utils/live/traccar_ws';
	import {
		createLiveFeed,
		followLinked,
		followedRow,
		followedName,
		sharedFlyBy
	} from '$lib/utils/liveFollow';
	import {
		createTripDetail,
		markerAt,
		spliceRange,
		tripViews,
		type LayerTier
	} from '$lib/utils/tripRefine';
	import { drivenLineLayers, drivenSegments } from '$lib/utils/trackLine';
	import { chevronConfig } from '$lib/utils/chevronLayer';
	import { markerLayer } from '$lib/utils/mapMarker';
	import TrackProgress from '$lib/components/insights/TrackProgress.svelte';
	import { NO_TRACK, NOT_MOVING, OFF_CORRIDOR_M, piecewiseLinear } from '$lib/utils/flybyCorridor';
	import { analysisCursor, firstTsAtKm, kmAtTs, tsAtKm } from '$lib/stores/analysisCursor';
	import { deviceRefKey, parseDeviceRefKey } from '$lib/deviceRef';
	import { ParkedWatch } from '$lib/utils/parked';
	import { USER_PREFS_DEFAULTS } from '$lib/userPrefs';
	import type { FrontendDevice } from '../../layout-helpers';
	import { cumulativeKm, kmNearScreen, pointAtKm, routeHasExtent } from '$lib/utils/routeGeometry';
	import { bearingBetween, type FollowSample } from '$lib/utils/follow/followEngine';
	import type { ViewportManager } from '$lib/utils/viewport/ViewportManager';
	import { fetchRouteStatsChunked } from '$lib/utils/routeStatsChunked';
	import {
		buildFoldGrid,
		GAP_FACTOR,
		type Grid,
		foldAt,
		gaussianSmoothMasked,
		tipLeft,
		type SpeedPositionRow,
		type FoldPositionRow
	} from '$lib/components/insights/routeChart';
	import FlyByPanel from '$lib/components/insights/FlyByPanel.svelte';
	import WholeButton from '$lib/components/insights/WholeButton.svelte';
	import { chartZoom, clampWindow, type Win } from '$lib/components/insights/chartZoom';
	import { drawTickClocks } from '$lib/components/insights/timeAxis';
	import ZoomHint from '$lib/components/insights/ZoomHint.svelte';
	import DriveNav, { type RowNav } from '$lib/components/insights/DriveNav.svelte';
	import DriveChart, {
		driveSeries,
		driveFailText,
		hasDriveRows
	} from '$lib/components/insights/DriveChart.svelte';
	import RetryNotice from '$lib/components/insights/RetryNotice.svelte';
	import InsightsPanel from '$lib/components/insights/InsightsPanel.svelte';
	import { clockAt, clockSecAt, dateText, minuteStamp, shortDate } from '$lib/utils/dateLabels';
	import DevicePanel, { listDevices } from '$lib/components/map/DevicePanel.svelte';
	import RouteInfoPanel from '$lib/components/map/RouteInfoPanel.svelte';
	import { goneDevices, selectedDevices, selectStartDevice } from '$lib/stores/devices';
	import {
		bakeStrip,
		speedStrip,
		buildCorridor,
		drawStripWindow,
		foldColumns,
		MIN_SPAN_KM,
		sectionsFromProfile,
		SPEED_EDGES
	} from '$lib/components/insights/flyby';
	import type { SessionUser } from '$lib/types';
	import type * as maplibregl from 'maplibre-gl';

	interface SpeedResponse {
		mode: 'speed';
		edges: number[];
		n_floor: number;
		cells_total: number;
		cells_matched: number;
		positions: SpeedPositionRow[];
	}
	/** hour: minute of the hour; day: local time of day; week: local hour of the week. */
	type FoldKind = 'hour' | 'day' | 'week';
	interface FoldResponse {
		mode: 'fold';
		fold?: FoldKind;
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
		speedMarks: number[];
		authorizedDevices?: FrontendDevice[];
		serverNames?: Record<string, string>;
		layerConfig: LayerTier[];
	}
	export let data: PageData;

	// ── The device list, the map sidebar's DevicePanel ────────────────────────────
	// Its checkbox toggles a device's tracks (the shared selectedDevices), its row
	// click follows the device (followDevice, the live source). Filtering matches
	// the map page's, because the pref is about the viewer, not about the page.
	// The track range applies as it changes; default the last 12 months.
	const now = new Date();
	let t_start: Date = new Date(now.getFullYear() - 1, now.getMonth(), now.getDate());
	let t_end: Date = now;
	$: prefs = data.user?.prefs ?? USER_PREFS_DEFAULTS;
	$: ({ devices: visibleDevices, disabledCount } = listDevices(
		data.authorizedDevices ?? [],
		prefs
	));

	// ── Tool menu (see stats/tools.ts) ───────────────────────────────────────────
	const TOOL = INSIGHTS_TOOLS.find((t) => t.href === '/insights/route-analysis')!;
	let menuOpen = false;
	if (browser) {
		menuOpen = insightsMenuOnArrival(get(page).url, data.authorizedDevices ?? []);
		rememberInsightsTool(TOOL.href);
	}
	// Bottom-nav "Insights" while already here = TOGGLE the tool sheet.
	$: if (browser && $insightsMenuRequest > 0) {
		menuOpen = !menuOpen;
		insightsMenuRequest.set(0);
	}

	// ── State ────────────────────────────────────────────────────────────────────
	const HOURS = Array.from({ length: 24 }, (_, i) => i);
	const CHART_ML = 40; // chart plot margins, shared by drawChart and the hover map
	const CHART_MR = 8;
	const CHART_MT = 6;
	const CHART_MB = 30;

	/** drive: the trip's own speed and value rows over time (DriveChart), a recorded trip only. */
	let mode: 'speed' | 'fold' | 'drive' = 'speed';
	let fold: FoldKind = 'hour';
	// Folds on the local clock (day, week) ask in the browser's zone.
	const TZ = browser ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'UTC';
	const FOLD_BUTTONS: { fold: FoldKind; label: string; short: string; title: string }[] = [
		{
			fold: 'hour',
			label: 'Minute-of-hour',
			short: 'Minute',
			title: 'When within the hour traffic passes each position (15 s bins)'
		},
		{
			fold: 'day',
			label: '24h',
			short: '24h',
			title: 'When in the day traffic passes each position, local time (15 min bins)'
		},
		{
			fold: 'week',
			label: 'Week',
			short: 'Week',
			title: 'When in the week traffic passes each position, local time (1 h bins)'
		}
	];
	const WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
	/** The fold chart's y axis: domain top, labelled ticks, title. */
	const FOLD_AXIS: Record<FoldKind, { max: number; ticks: [number, string][]; title: string }> = {
		hour: {
			max: 60,
			ticks: [0, 15, 30, 45, 60].map((v) => [v, String(v)]),
			title: 'min of hour'
		},
		day: {
			max: 24,
			ticks: [0, 6, 12, 18, 24].map((v) => [v, `${String(v).padStart(2, '0')}:00`]),
			title: 'time of day'
		},
		week: {
			max: 7,
			ticks: WEEKDAYS.map((d, i) => [i + 0.5, d]),
			title: 'day of week'
		}
	};
	let hour: number | null = null; // speed mode only; null = all-time
	let smooth = true; // speed mode: POC's gaussian display smoothing (masked)
	let foldSmooth = true; // folds: the same smoothing, circular in time
	let hoverKm: number | null = null; // chart hover -> map marker + chart guide
	let stats: RouteStatsResponse | null = null;
	let statsLoading = false;
	let statsError: string | null = null;

	// ── Map ──────────────────────────────────────────────────────────────────────
	// Camera continuity: last in-session view wins over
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

	let src: 'device' | 'route' = 'device';
	// Phone: the controls fold to one line once something is shown.
	let filtersOpen = true;
	// Route mode is always picking: RouteInfoPanel's clear (the bin) turns
	// routingMode off, which on the map ends routing but here would leave the map
	// deaf to the next start and end.
	$: if (mounted && src === 'route' && !$routingMode) routingMode.set(true);

	function setSrc(next: 'device' | 'route', write = true): void {
		src = next;
		routingMode.set(next === 'route');
		if (next === 'route') followDevice.set(null);
		pointRouteMode.set(next === 'device');
		if (write) writeUrl();
	}

	const analysisUrl = urlSlice('analysis');
	const rangeUrl = urlSlice('range');
	const tripUrl = urlSlice('trip');
	// Until mount has read the link, writing would erase it.
	let mounted = false;
	// The page opened on a linked trip. Its from/to are still the URL's while that
	// trip loads or shows its error (no stats is not "no trip"); stats arriving,
	// the card closing or the source switching ends it.
	let linkPending = false;
	// Until the linked trip is asked for, the link alone says that a drive opens.
	let driveArriving =
		analysisUrl.read(get(page).url).src !== 'route' &&
		!!linkedTrip(get(page).url, data.authorizedDevices ?? [])?.window;
	function writeUrl(): void {
		if (!mounted) return;
		// A standing device's last drive is not the link: reopened, it is followed.
		const t = src === 'device' && !standing ? get(pointRouteStats) : null;
		if (standing) tripUrl.write({ device: standing.key });
		analysisUrl.write({ src });
		rangeUrl.write({ period: formatPeriod(t_start, t_end) });
		// A trip window, and the device it belongs to. The device is written
		// SEPARATELY and never as null: `device` is the app-wide device
		// selection (urlState.ts), shared with trip-replay and the insights
		// hub, and clearing it whenever no trip happened to be loaded wiped a
		// device the user had chosen — so arriving on any other page lost it.
		// With no trip, only from/to are touched, and they are cleared as a pair.
		if (t) {
			tripUrl.write({
				device: deviceRefKey({ serverId: t.serverId, deviceId: t.deviceId })
			});
		}
		if (linkPending && src === 'device' && !t) {
			if (get(pointRouteLoading) || get(pointRouteError) !== null) return;
		}
		linkPending = false;
		tripUrl.write({
			from: t ? new Date(t.from).toISOString() : null,
			to: t ? new Date(t.to).toISOString() : null
		});
	}
	// A loaded trip is part of the link, so it can be sent and reopened.
	$: if ($pointRouteStats !== undefined) writeUrl();
	$: if (t_start && t_end) writeUrl();
	// Closing an error card (error -> null) is what ends a failed link's hold.
	$: if ($pointRouteLoading || $pointRouteError === null) writeUrl();

	// One source at a time: following a device drops the trip, picking a trip
	// drops the follow.
	let prevFollow: string | null = null;
	$: {
		if ($followDevice !== null && $followDevice !== prevFollow && mounted) clearPointRoute();
		prevFollow = $followDevice;
	}
	$: if ($pointRouteStats && get(followDevice) !== null) followDevice.set(null);

	const fly = sharedFlyBy();
	const flyStatus = fly.status;

	// ── A standing device has no live track: its last drive until it sets off ────
	let watch: { key: string; parked: ParkedWatch } | null = null;
	let standing: { key: string; name: string; from: number } | null = null;
	$: noTrack =
		source === 'live' && !$fly.corridor && ($fly.error === NO_TRACK || $fly.error === NOT_MOVING);
	$: if (mounted && noTrack && $followDevice !== null && watch?.key !== $followDevice)
		watchStanding($followDevice);
	// Nothing is asked for a gone device; a drive of it that is up stays.
	$: if (watch && $goneDevices.has(watch.key)) stopStanding();
	$: watch?.parked.see($LiveData.positions?.[watch.key], clockMs);
	$: standingShown =
		src === 'device' && standing && $pointRouteStats?.from === standing.from ? standing : null;
	// Something else was picked: nothing is waiting for this device any more.
	$: if (
		watch &&
		(($followDevice !== null && $followDevice !== watch.key) || (standing && !standingShown))
	)
		stopStanding();

	function watchStanding(key: string): void {
		stopStanding();
		const parked = new ParkedWatch(key, (p) => {
			if (p && noTrack && get(followDevice) === key) void showLastDrive(key, p.since);
			else if (!p && standing) {
				// It set off: live again.
				stopStanding();
				clearPointRoute();
				followDevice.set(key);
			}
		});
		watch = { key, parked };
		parked.see(get(LiveData).positions?.[key], Date.now());
		void parked.ask();
	}

	function stopStanding(): void {
		watch?.parked.stop();
		watch = null;
		standing = null;
	}

	/** The drive that arrived where the device stands. */
	async function showLastDrive(key: string, arrived: number): Promise<void> {
		const ref = parseDeviceRefKey(key);
		if (!ref) return;
		const name = liveLabel;
		linkedOpen = true;
		await selectPointRoute(ref.deviceId, ref.serverId, Math.round(arrived / 1000));
		const drive = get(pointRouteStats);
		if (watch?.key !== key || !drive || deviceRefKey(drive) !== key) return;
		standing = { key, name, from: drive.from };
		writeUrl();
	}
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
	$: followed = followedRow(data.authorizedDevices, $followDevice);
	$: liveLabel = followedName(followed, $followDevice, $LiveData.devices) ?? SOURCE_NAME.live;

	// A trip thinned once (tripViews), so geometry, timeline and trace cannot disagree.
	$: trip = $pointRoutePath.length > 1 ? tripViews($pointRoutePath) : null;
	$: tripCoords = trip?.coords ?? null;
	$: source = (
		src === 'route'
			? $routeInfo.length > 0
				? 'planned'
				: null
			: tripCoords
				? 'trip'
				: $followDevice !== null
					? 'live'
					: null
	) as SourceKind | null;
	$: if ($isMobile && source) filtersOpen = false;

	let seenEndpointKey = '';
	$: seenEndpointKey = $routeEndpoints
		? `${$routeEndpoints.start.join(',')}|${$routeEndpoints.end.join(',')}`
		: '';

	// The live source is the only one that needs feeding; the other two are stores
	// that already hold their whole answer.
	const feed = createLiveFeed(fly, { enabled: false });
	$: feed.setEnabled(source === 'live');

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
	// A live corridor's chart axis is the feed's distance; stats, fold and map geometry
	// stay on the polyline's own km (activeCum), and this takes one to the other.
	$: liveAxisKm = source === 'live' ? $fly.cumM.map((m) => m / 1000) : null;
	const toPolyKm = (km: number): number =>
		liveAxisKm && activeCum ? piecewiseLinear(liveAxisKm, Array.from(activeCum), km) : km;
	$: route =
		activeCoords && activeCum
			? { coords: activeCoords, distanceKm: activeCum[activeCum.length - 1] }
			: null;

	// A new corridor invalidates the per-mode stats cache. The live source keeps
	// its own corridor (flybyEngine prices it on every rebuild), so it never goes
	// through the cache at all.
	let routeKey = '';
	let liveCoords: [number, number][] | null = null;
	let liveGen = 0;
	$: if (source === 'live' && $fly.coords !== liveCoords) {
		liveCoords = $fly.coords;
		liveGen += 1;
	}
	$: {
		const k =
			source === 'planned'
				? `planned:${seenEndpointKey}`
				: source === 'trip' && $pointRouteStats
					? `trip:${$pointRouteStats.deviceId}:${$pointRouteStats.from}:${$pointRouteStats.to}`
					: source === 'live'
						? `live:${liveGen}`
						: '';
		if (k !== routeKey) {
			const rebuilt = k.startsWith('live:') && routeKey.startsWith('live:');
			routeKey = k;
			dropPick();
			abort?.abort();
			// A live rebuild keeps the previous fold on screen until its own arrives.
			if (!rebuilt) stats = null;
			statsError = null;
			statsCache.clear();
		}
	}

	// ── Stats fetch (cached per mode/hour; single request in flight) ─────────────
	const statsCache = new Map<string, RouteStatsResponse>();
	let inflight = false;
	let abort: AbortController | null = null;
	let progress: { done: number; total: number } | null = null;

	function statsKey(): string {
		return mode === 'speed' ? `speed:${hour ?? 'all'}` : `fold:${fold}`;
	}

	/** Route length the shown stats were computed on; the live corridor moves under them. */
	let statsKm = 0;

	/** /api/route-stats params for a chart mode. */
	function statsParams(
		m: 'speed' | 'fold',
		h: number | null,
		f: FoldKind
	): { mode: string; hour?: number; fold?: FoldKind; tz?: string } {
		const params: { mode: string; hour?: number; fold?: FoldKind; tz?: string } = { mode: m };
		if (m === 'speed' && h !== null) params.hour = h;
		if (m === 'fold') Object.assign(params, { fold: f, tz: TZ });
		return params;
	}

	async function requestStats(): Promise<void> {
		// The live source prices its own speed corridor on each rebuild; only a fold
		// is asked for here. The drive view reads the trip's own rows.
		if (!route || mode === 'drive' || (source === 'live' && mode !== 'fold')) return;
		// A parked followed device has no extent: not an error, the hint says so.
		if (source === 'live' && !routeHasExtent(route.coords)) return;
		const key = statsKey();
		const reqKm = route.distanceKm;
		const cached = statsCache.get(key);
		if (cached) {
			// Mode/hour switch back onto already-fetched params: instant.
			stats = cached;
			statsKm = reqKm;
			statsError = null;
			return;
		}
		if (inflight) return; // the completion path below reconciles moved params
		inflight = true;
		statsLoading = true;
		statsError = null;
		const reqRouteKey = routeKey;
		try {
			const params = statsParams(mode, hour, fold);
			abort = new AbortController();
			const live = () => reqRouteKey === routeKey && statsKey() === key;
			const payload = await fetchRouteStatsChunked(route.coords, activeCum!, params, {
				signal: abort.signal,
				onProgress: (done, total, merged) => {
					if (!live()) return;
					progress = { done, total };
					if (merged) {
						stats = merged as unknown as RouteStatsResponse;
						statsKm = reqKm;
					}
				}
			});
			if (reqRouteKey === routeKey) {
				statsCache.set(key, payload as unknown as RouteStatsResponse);
				if (statsKey() === key) {
					stats = payload as unknown as RouteStatsResponse;
					statsKm = reqKm;
				}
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

	$: if (browser && route && (source !== 'live' || mode === 'fold')) {
		// Touch reactive deps so Svelte re-runs this block when they change.
		// eslint-disable-next-line @typescript-eslint/no-unused-expressions
		(mode, hour, fold);
		requestStats();
	}

	// Chart <-> map linking: hovering the chart at a distance shows that point on
	// the map; on a trip, on the drawn line at the time of that km (markerAt).
	$: hoverPoint =
		hoverKm !== null
			? markerAt(
					source === 'live' ? toPolyKm(hoverKm) : hoverKm,
					markerTrip,
					drawnTrip,
					activeCoords,
					activeCum
				)
			: null;

	/** Fold chart: pointer height as a fraction of the value axis, 0 = bottom. */
	let hoverFoldY: number | null = null;
	function chartYFromEvent(e: PointerEvent): number | null {
		if (!chartCanvas) return null;
		const rect = chartCanvas.getBoundingClientRect();
		const w = (e.clientY - rect.top - CHART_MT) / (rect.height - CHART_MT - CHART_MB);
		return w < 0 || w > 1 ? null : 1 - w;
	}
	const hhmm = (s: number) =>
		`${String(Math.floor(s / 3600) % 24).padStart(2, '0')}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}`;
	const mmss = (s: number) =>
		`${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
	/** The fold cell under the pointer: its time span, weight and share of that position's traffic. */
	$: foldCell = (() => {
		if (!stats || stats.mode !== 'fold' || hoverKm === null || hoverFoldY === null) return null;
		const { positions, n_bins, bin_s } = stats;
		if (!positions.length || !route) return null;
		let best = positions[0];
		for (const p of positions)
			if (Math.abs(p.cum_km - hoverKm) < Math.abs(best.cum_km - hoverKm)) best = p;
		const span = chartView ? chartView[1] - chartView[0] : route.distanceKm;
		const colKm =
			route.distanceKm /
			foldColumns(
				positions.map((p) => p.cum_km),
				route.distanceKm
			);
		const near = Math.abs(best.cum_km - hoverKm) <= Math.max(colKm * GAP_FACTOR, span / 600);
		const bin = Math.min(n_bins - 1, Math.floor(hoverFoldY * n_bins));
		const s0 = bin * bin_s;
		const kind = stats.fold ?? 'hour';
		const when =
			kind === 'week'
				? `${WEEKDAYS[Math.floor(bin / 24)]} ${hhmm((bin % 24) * 3600)}–${hhmm(((bin % 24) + 1) * 3600)}`
				: kind === 'day'
					? `${hhmm(s0)}–${hhmm(s0 + bin_s)}`
					: `min ${mmss(s0)}–${mmss(s0 + bin_s)}`;
		const w = near ? (best.bins[String(bin)] ?? 0) : 0;
		return { when, w, share: near && best.w > 0 ? w / best.w : 0, near };
	})();

	/** The drive's time at the pointer, as the speed chart's tip names it. */
	$: foldTs = hoverKm === null ? null : (clockOf?.(hoverKm) ?? null);

	let chartPtr = { x: 0, w: 0, h: 0 };
	let foldTipW = 0;
	let foldTipH = 0;
	$: foldTipAt = {
		left: tipLeft(chartPtr.x, foldTipW, chartPtr.w),
		top: chartPtr.h - CHART_MB + (CHART_MB - foldTipH) / 2
	};
	function onChartMove(e: PointerEvent) {
		const zoomed = foldZoom.move(e);
		if (zoomed) {
			if (zoomed === 'drag') hoverKm = null;
			return;
		}
		hoverKm = chartKmFromEvent(e, foldScrub);
		if (foldScrub && hoverKm !== null) pickKm(hoverKm, false);
		if (foldScrub) foldZoom.edge(e.clientX);
		hoverFoldY = chartYFromEvent(e);
		const r = (e.currentTarget as HTMLCanvasElement).getBoundingClientRect();
		chartPtr = { x: e.clientX - r.left, w: r.width, h: r.height };
	}

	/** A press scrubs, Shift+press pans a zoomed chart, a second finger pinches. */
	function onChartDown(e: PointerEvent & { currentTarget: HTMLCanvasElement }) {
		if (foldZoom.down(e) === 'pinch') {
			foldScrub = false;
			foldDragging = false;
			hoverKm = null;
			return;
		}
		if (e.shiftKey) {
			foldDragging = foldZoom.dragStart(e);
			return;
		}
		const km = chartKmFromEvent(e);
		if (km === null) return;
		foldScrub = true;
		e.currentTarget.setPointerCapture(e.pointerId);
		pickKm(km, true);
	}

	function onChartUp(e: PointerEvent) {
		foldZoom.up(e);
		foldScrub = false;
		foldDragging = false;
	}

	/** The fold chart's x axis, km: the route its stats were computed on. */
	const foldKm = (): number => statsKm || route?.distanceKm || 0;

	/** The km under a pointer event; outside the plot null, or the nearer end with `clamp`. */
	function chartKmFromEvent(e: PointerEvent, clamp = false): number | null {
		if (!chartCanvas || !route) return null;
		const rect = chartCanvas.getBoundingClientRect();
		const plotW = rect.width - CHART_ML - CHART_MR;
		let px = e.clientX - rect.left - CHART_ML;
		if (clamp) px = Math.max(0, Math.min(plotW, px));
		if (plotW <= 0 || px < 0 || px > plotW) return null;
		const [a, b] = chartView ?? [0, foldKm()];
		return a + (px / plotW) * (b - a);
	}

	// Zoom and pan of the fold chart, as of the speed chart and on the same window.
	let foldDragging = false;
	const foldZoom = chartZoom({
		plot: () => {
			if (!chartCanvas) return null;
			const r = chartCanvas.getBoundingClientRect();
			return { left: r.left + CHART_ML, width: r.width - CHART_ML - CHART_MR };
		},
		extent: () => [0, foldKm()],
		view: () => chartView,
		set: (v) => (chartView = v),
		minSpan: MIN_SPAN_KM,
		scrolled: (v, u) => {
			hoverKm = v[0] + u * (v[1] - v[0]);
			pickKm(hoverKm, false);
		}
	});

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
						speedStats && source === 'trip' && $tripChart
							? spliceRange(speedStats.positions, $tripChart.positions, (p) => p.cum_km)
							: (speedStats?.positions ?? []),
						speedStats?.edges ?? SPEED_EDGES,
						route.distanceKm,
						undefined,
						tripTopKmh
					)
				: null;
	// The smoothing toggle applies to the corridor's grid (speedStrip).
	// Columns here are DEFAULT_COL_M (20 m) rather than routeKm/600, so sigmaCol=1
	// is a slightly tighter blur in metres than it was; the shape is unchanged.
	// Baked once per corridor, setting and mode: every live fix sets the corridor again.
	let strip: HTMLCanvasElement | null = null;
	let baked: unknown[] = [];
	$: if (corridor !== baked[0] || smooth !== baked[1] || $brightMode !== baked[2]) {
		baked = [corridor, smooth, $brightMode];
		strip = corridor ? speedStrip(corridor, $brightMode, smooth) : null;
	}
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

	// ── Press or drag on a chart: the map follows that point ─────────────────────
	// Same camera session as a followed device (ViewportManager): eased recenter,
	// gesture yield and resume, heading rotation when the map is tilted. The chart
	// itself does not move.
	let viewport: ViewportManager | null = null;
	let pickedKm: number | null = null;
	let pickFollow = false;
	/** Half the path span the heading at the point is taken over, km. */
	const HEADING_SPAN_KM = 0.03;
	/** The map marker and the camera target: the chart cursor, else the picked point. */
	$: markerKm = cursorKm ?? pickedKm;

	function pickKm(km: number, start: boolean) {
		if (source === 'live' || !activeCoords) return;
		pickedKm = km;
		if (!start) return;
		pickFollow = true;
		viewport?.beginFollow(pickTarget, undefined, true);
	}

	function dropPick() {
		pickedKm = null;
		// A device follow owns the camera now; it is not this session's to end.
		if (pickFollow && get(followDevice) === null) viewport?.endFollow();
		pickFollow = false;
	}

	function pickTarget(): FollowSample | null {
		const km = markerKm;
		if (km == null || !activeCoords || !activeCum) return null;
		const [lng, lat] =
			markerAt(km, markerTrip, drawnTrip, activeCoords, activeCum) ??
			pointAtKm(activeCoords, activeCum, km);
		const a = pointAtKm(activeCoords, activeCum, km - HEADING_SPAN_KM);
		const b = pointAtKm(activeCoords, activeCum, km + HEADING_SPAN_KM);
		return {
			latitude: lat,
			longitude: lng,
			course: bearingBetween(a[1], a[0], b[1], b[0]),
			speed:
				source === 'trip' && trip
					? speedAtKm(panelTrail, km)
					: panelGapSpeed.length
						? speedAtKm(panelGapSpeed, km)
						: 0
		};
	}

	let foldScrub = false;
	$: panelTrail =
		source === 'live'
			? $fly.trail
			: source === 'trip' && trip
				? $tripChart
					? spliceRange(trip.trail, $tripChart.trail, (p) => p.km)
					: trip.trail
				: [];
	/** An open drive's clock time at a km, for the km views; a planned or live route has none. */
	$: clockOf =
		source === 'trip' && trip
			? (
					(fixes) => (km: number) =>
						firstTsAtKm(fixes, km)
				)(panelTrail as { km: number; ts: number }[])
			: null;
	// Planned route: OSRM's speed per segment, placed at the segment's midpoint km.
	// activeCoords is routeInfo[0].coords, so segment i spans activeCum[i]..[i + 1].
	$: panelGapSpeed =
		source === 'planned' && activeCum && $routeInfo[0]?.speed_kmh?.length
			? $routeInfo[0].speed_kmh
					.slice(0, activeCum.length - 1)
					.map((kmh, i) => ({ km: (activeCum[i] + activeCum[i + 1]) / 2, kmh }))
			: [];
	$: hasCursor = cursorKm != null;
	/** Band header, right: whose data and when. */
	$: sourceInfo =
		source === 'live'
			? `${liveLabel} · live`
			: source === 'trip' && $pointRouteStats
				? `${
						visibleDevices.find(
							(d) => d.serverId === $pointRouteStats.serverId && d.id === $pointRouteStats.deviceId
						)?.name ?? `Device ${$pointRouteStats.deviceId}`
					} · ${tripWhen($pointRouteStats.from, $pointRouteStats.to)}`
				: source === 'planned'
					? 'Planned route'
					: '';
	const driveStart = (ms: number) => `${shortDate(ms)} ${clockAt(ms)}`;
	/** dd.mm.yyyy HH:MM–HH:MM, the end date written out only when it differs. */
	function tripWhen(from: number, to: number): string {
		return dateText(from) === dateText(to)
			? `${minuteStamp(from)}–${clockAt(to)}`
			: `${minuteStamp(from)} – ${minuteStamp(to)}`;
	}
	// Sections name the stretch a cursor is on; with nothing travelling the
	// corridor they are unlabelled lines, so they are not drawn.
	$: panelMode = hasCursor ? windowMode : 'whole';
	$: speedChart = !!corridor && mode === 'speed';
	$: foldChart = !speedChart && mode !== 'drive' && !!stats && stats.mode === 'fold';

	// ── Drive view: the trip's own rows over time (DriveChart, as in Drives) ─────
	// Its time axis meets the page's km through the trip's timeline: its hover is
	// the page's hover, its press and drag are pickKm, as on the speed chart.
	/** /api/drives/series answers windows up to its MAX_SPAN_H, 24 h. */
	const DRIVE_MAX_MS = 24 * 3_600_000;
	$: driveTrip =
		source === 'trip' &&
		$pointRouteStats &&
		$pointRouteStats.to - $pointRouteStats.from <= DRIVE_MAX_MS
			? $pointRouteStats
			: null;
	/** The drive's columns, undefined until they are here. */
	let series: Awaited<ReturnType<typeof driveSeries>> | undefined;
	/** Why they did not load; it stays while Try again asks, so the Drive view does too. */
	let seriesFail: string | null = null;
	let seriesRetrying = false;
	let seriesTrip: PointRouteStats | null = null;
	let seriesCtl: AbortController | null = null;
	// Asked for once per recorded trip of 24 h or less as it loads: whether it has value
	// rows decides the Drive button, and the view reuses these columns.
	$: loadSeries(driveTrip);
	/** The Drive view exists only for a trip with a value besides speed: speed alone repeats the speed chart. */
	$: driveView = driveTrip && (seriesFail !== null || hasDriveRows(series)) ? driveTrip : null;
	// A planned route, a followed device, a trip over 24 h or one with speed alone has no drive view.
	$: noDriveView = source !== null && (!driveTrip || series !== undefined) && !driveView;
	$: if (mode === 'drive' && noDriveView) mode = 'speed';

	function loadSeries(t: PointRouteStats | null): void {
		if (t === seriesTrip) return;
		seriesTrip = t;
		seriesCtl?.abort();
		series = undefined;
		seriesFail = null;
		seriesRetrying = false;
		if (t) askSeries(t);
	}
	function askSeries(t: PointRouteStats): void {
		const ctl = (seriesCtl = new AbortController());
		driveSeries(t, ctl.signal).then(
			(s) => {
				if (ctl.signal.aborted) return;
				series = s;
				seriesFail = null;
				seriesRetrying = false;
			},
			(error) => {
				if (ctl.signal.aborted) return;
				seriesFail = driveFailText(error);
				seriesRetrying = false;
			}
		);
	}
	function retrySeries(): void {
		if (!seriesTrip) return;
		seriesRetrying = true;
		askSeries(seriesTrip);
	}
	const kmAtMs = (ms: number) => (trip ? kmAtTs(trip.timeline, ms) : null);
	/** The instant the drive view marks: the hovered km, else the marker's. */
	$: driveKm = hoverKm ?? markerKm;
	$: driveAt = trip && driveKm != null ? tsAtKm(trip.timeline, driveKm) : null;
	function drivePick(ms: number, start: boolean): void {
		const km = kmAtMs(ms);
		if (km !== null) pickKm(km, start);
	}

	// ── Map pointer near the line: the charts read that point ────────────────────
	/** How near the drawn line, screen px, the map pointer has to come. */
	const NEAR_LINE_PX = 16;
	function attachMap(m: maplibregl.Map): () => void {
		const detach = tripDetail.attachMap(m);
		const onMove = (e: maplibregl.MapMouseEvent) => {
			const km =
				source !== 'live' && activeCoords && activeCum
					? kmNearScreen(activeCoords, activeCum, [e.point.x, e.point.y], NEAR_LINE_PX, m)
					: null;
			if (km !== hoverKm) hoverKm = km;
		};
		const onOut = () => (hoverKm = null);
		m.on('mousemove', onMove);
		m.on('mouseout', onOut);
		return () => {
			detach();
			m.off('mousemove', onMove);
			m.off('mouseout', onOut);
		};
	}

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
		(smooth,
			foldSmooth,
			hoverKm,
			hoverFoldY,
			$fly,
			clockMs,
			panelTrail,
			clockOf,
			chartView,
			$themeVersion,
			$brightMode);
		drawChart();
	}

	// Only a trip opened from a link is framed; one picked on the map is in view.
	let linkedOpen = false;
	const frameDrive = createDriveFramer();
	// A camera in the URL is the user's (urlCarry.ts): the frame stays out of its way.
	const hasCamera = Object.values(urlSlice('camera').read(get(page).url)).some((v) => v !== null);
	$: if (linkedOpen && !hasCamera) frameDrive(viewport, $pointRouteStats, $pointRoutePath);

	let stopFeed = () => {};
	let stopLinked = () => {};
	onMount(() => {
		stopFeed = feed.start();
		// A trip named in the URL is a deliberate arrival: load it before anything
		// else can claim the source. /extent resolves the trip around an instant, so
		// a window spanning several trips analyses the one at its midpoint.
		const q = analysisUrl.read(get(page).url);
		const link = linkedTrip(get(page).url, data.authorizedDevices ?? []);
		const period = parsePeriod(rangeUrl.read(get(page).url).period);
		if (period) [t_start, t_end] = period;
		// The linked trip's device draws its tracks, so the trip sits among them.
		// Otherwise the page opens on the URL's device, else the main device.
		if (link?.window) selectedDevices.toggle(link.device, true);
		else
			restoreSelection = selectStartDevice(
				[tripUrl.read(get(page).url).device, data.user?.prefs?.mainDevice],
				(data.authorizedDevices ?? []).map((d) => ({ serverId: d.serverId, deviceId: d.id }))
			);
		setSrc(q.src === 'route' ? 'route' : 'device', false);
		if (link?.window) {
			linkedOpen = true;
			linkPending = true;
			void selectPointRoute(
				link.device.deviceId,
				link.device.serverId,
				Math.round(link.window.at / 1000)
			);
		}
		driveArriving = false;
		mounted = true;
		writeUrl();
		// The live source reads $LiveData, which is only fed while the socket is up.
		openTRCWebSocket();
		// A bare ?device= (no planned route, no stored drive) is the app-wide follow:
		// recovered here after a reload or full load, which lose the in-memory one.
		// A planned route or a drive window is a deliberate source of its own.
		if (q.src !== 'route' && !link?.window)
			stopLinked = followLinked(get(page).url, data.authorizedDevices ?? []);
	});

	let clockMs = Date.now();
	const clockTimer = browser ? setInterval(() => (clockMs = Date.now()), 5000) : null;

	/** Puts back the selection the start device replaced. */
	let restoreSelection = () => {};

	onDestroy(() => {
		stopStanding();
		stopLinked();
		restoreSelection();
		if (clockTimer) clearInterval(clockTimer);
		resizeObs?.disconnect();
		abort?.abort();
		seriesCtl?.abort();
		stopFeed();
		tripDetail.destroy();
		// followDevice is left as the page left it: the device list's follow.
		foldZoom.destroy();
		if (browser) {
			routingMode.set(false);
			pointRouteMode.set(false);
		}
	});

	/** Canvas colours, read once per mode: a probe per call is too dear for a draw. */
	const colours = new Map<string, string>();
	function colour(name: string): string {
		let c = colours.get(name);
		if (!c) colours.set(name, (c = cssColour(name, chartWrap ?? undefined)));
		return c;
	}
	$: if ($themeVersion !== undefined) colours.clear();

	/** The fold's grid, baked once per data, smoothing, length and mode. */
	let foldBaked: { of: unknown[]; strip: HTMLCanvasElement; grid: Grid } | null = null;
	function foldStrip(data: FoldResponse, smoothed: boolean, km: number) {
		const of = [data, smoothed, km, $brightMode];
		if (!foldBaked?.of.every((v, i) => v === of[i])) {
			const columns = foldColumns(
				data.positions.map((p) => p.cum_km),
				km
			);
			const raw = buildFoldGrid(data.positions, data.n_bins, km, columns);
			const grid = smoothed ? gaussianSmoothMasked(raw, 1, 1, true) : raw;
			// The bake (row flip, turbo, background for an empty bin) is the fly-by's.
			foldBaked = { of, strip: bakeStrip(grid, $brightMode), grid };
		}
		return foldBaked;
	}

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
		const mT = CHART_MT;
		const mB = CHART_MB;
		const plotW = Math.max(10, cssW - mL - mR);
		const plotH = cssH - mT - mB;

		ctx.fillStyle = colour('--km-surface-sunk');
		ctx.fillRect(0, 0, cssW, cssH);

		const routeKm = foldKm();
		const [k0, k1] = chartView ?? [0, routeKm];
		// The hover tip reads the raw bins either way.
		const { strip, grid } = foldStrip(stats, foldSmooth, routeKm);
		// Upscaling: crisp cell blocks; downscaling: average so rows aren't dropped.
		ctx.imageSmoothingQuality = 'high';
		const plot: [number, number, number, number] = [mL, mT, plotW, plotH];
		drawStripWindow(ctx, strip, grid, routeKm / grid.nCols, [k0, k1], plot);
		ctx.imageSmoothingEnabled = true;

		// Axes: ~5 ticks on x (d3-scale for the tick math only), the fold's own on y.
		const axis = FOLD_AXIS[stats.fold ?? 'hour'];
		const yMax = axis.max;
		const x = scaleLinear()
			.domain([k0, k1])
			.range([mL, mL + plotW]);
		const y = scaleLinear()
			.domain([0, yMax])
			.range([mT + plotH, mT]);
		ctx.fillStyle = colour('--km-text-muted');
		ctx.strokeStyle = colour('--km-text-muted');
		ctx.lineWidth = 1;
		ctx.font = '10px sans-serif';

		ctx.textAlign = 'center';
		ctx.textBaseline = 'top';
		const tickText = x.tickFormat(5);
		const kmTicks = x.ticks(5);
		for (const t of kmTicks) {
			const px = x(t);
			ctx.beginPath();
			ctx.moveTo(px, mT + plotH);
			ctx.lineTo(px, mT + plotH + 3);
			ctx.stroke();
			ctx.fillText(tickText(t), px, mT + plotH + 5);
		}
		if (clockOf) drawTickClocks(ctx, kmTicks, clockOf, x, [mT + plotH + 5, mT + plotH + 17], cssW);
		else {
			ctx.font = '11px sans-serif';
			ctx.fillText('km', mL + plotW / 2, mT + plotH + 17);
		}

		ctx.font = '10px sans-serif';
		ctx.textAlign = 'right';
		ctx.textBaseline = 'middle';
		for (const [t, label] of axis.ticks) {
			const py = y(t);
			ctx.beginPath();
			ctx.moveTo(mL - 3, py);
			ctx.lineTo(mL, py);
			ctx.stroke();
			ctx.fillText(label, mL - 5, py);
		}
		ctx.save();
		ctx.translate(10, mT + plotH / 2);
		ctx.rotate(-Math.PI / 2);
		ctx.font = '11px sans-serif';
		ctx.textAlign = 'center';
		ctx.fillText(axis.title, 0, 0);
		ctx.restore();

		// The drive's own line at its fix times: the live device's trail, or the
		// recorded trip's (as the speed chart draws it). A wrap of the fold breaks it.
		const kind = stats.fold ?? 'hour';
		const live = source === 'live' && $fly.corridor;
		const own =
			live || source === 'trip'
				? panelTrail.map((p) => [live ? toPolyKm(p.km) : p.km, 't' in p ? p.t : p.ts] as const)
				: [];
		if (own.length > 1) {
			const pts = own.map(([km, t]) => [x(km), y(foldAt(t, kind))] as const);
			ctx.save();
			ctx.beginPath();
			ctx.rect(mL, mT, plotW, plotH);
			ctx.clip();
			for (const [w, c] of [
				[4, colour('--km-chart-halo')],
				[2, colour('--km-text-strong')]
			] as const) {
				ctx.lineWidth = w;
				ctx.strokeStyle = c;
				ctx.beginPath();
				pts.forEach(([px, py], i) => {
					if (i && Math.abs(py - pts[i - 1][1]) < plotH / 2) ctx.lineTo(px, py);
					else ctx.moveTo(px, py);
				});
				ctx.stroke();
			}
			ctx.restore();
		}

		if (live) {
			ctx.save();
			ctx.beginPath();
			ctx.rect(mL, mT, plotW, plotH);
			ctx.clip();
			const ny = y(foldAt(clockMs, kind));
			ctx.strokeStyle = colour('--km-chart-guide-85');
			ctx.lineWidth = 1;
			ctx.setLineDash([4, 4]);
			ctx.beginPath();
			ctx.moveTo(mL, ny);
			ctx.lineTo(mL + plotW, ny);
			ctx.stroke();
			ctx.setLineDash([]);
			const nx = x(Math.min(toPolyKm($fly.positionKm), routeKm));
			ctx.fillStyle = colour('--km-text-strong');
			ctx.strokeStyle = colour('--km-chart-own-halo');
			ctx.lineWidth = 2;
			ctx.beginPath();
			ctx.arc(nx, ny, 5, 0, Math.PI * 2);
			ctx.fill();
			ctx.stroke();
			ctx.restore();
			const d = new Date(clockMs);
			const label = `now ${clockAt(d.getTime())}`;
			ctx.font = '10px sans-serif';
			ctx.fillStyle = colour('--km-text-strong');
			ctx.textAlign = 'right';
			ctx.textBaseline = ny - mT < 14 ? 'top' : 'bottom';
			ctx.fillText(label, mL + plotW - 4, ny + (ny - mT < 14 ? 3 : -3));
		}

		// Hover guide: vertical line + km label at the hovered distance.
		if (hoverKm !== null && hoverKm >= k0 && Math.min(hoverKm, routeKm) <= k1) {
			const gx = x(Math.min(hoverKm, routeKm));
			ctx.strokeStyle = colour('--km-chart-guide-85');
			ctx.beginPath();
			ctx.moveTo(gx, mT);
			ctx.lineTo(gx, mT + plotH);
			ctx.stroke();
			if (hoverFoldY !== null) {
				const gy = mT + plotH * (1 - hoverFoldY);
				ctx.setLineDash([2, 3]);
				ctx.beginPath();
				ctx.moveTo(mL, gy);
				ctx.lineTo(mL + plotW, gy);
				ctx.stroke();
				ctx.setLineDash([]);
			}
			ctx.fillStyle = colour('--km-text-strong');
			ctx.font = '10px sans-serif';
			ctx.textAlign = gx > mL + plotW - 40 ? 'right' : 'left';
			ctx.textBaseline = 'top';
			ctx.fillText(
				`${hoverKm.toFixed(k1 - k0 < 5 ? 2 : 1)} km`,
				gx + (gx > mL + plotW - 40 ? -4 : 4),
				mT + 2
			);
		}
	}

	// ── A trip loaded stepped down: map line and chart refined (tripRefine.ts) ────
	const tripDetail = createTripDetail(data.layerConfig);
	const tripLine = tripDetail.line;
	const tripChart = tripDetail.chart;
	$: tripDetail.setTrip(
		source === 'trip' && trip && $pointRouteStats
			? {
					serverId: $pointRouteStats.serverId,
					deviceId: $pointRouteStats.deviceId,
					from: $pointRouteStats.from,
					to: $pointRouteStats.to,
					detail: $pointRouteStats.detail,
					loaded: $pointRoutePath,
					timeline: trip.timeline
				}
			: null
	);
	// ── One zoom window for all views ────────────────────────────────────────────
	/** The km views' zoom window, axis km; null = the whole route. */
	let chartView: Win | null = null;
	/** The same stretch on Drive's clock, epoch ms. */
	let msView: Win | null = null;
	/** The chartView msView was last brought in line with. */
	let syncedView: Win | null = null;
	// Converted only as one side moves: a stop has time and no distance, so a trip
	// there and back would lose it.
	$: if (chartView !== syncedView) {
		syncedView = chartView;
		const a = chartView && trip ? tsAtKm(trip.timeline, chartView[0]) : null;
		const b = chartView && trip ? tsAtKm(trip.timeline, chartView[1]) : null;
		msView = a !== null && b !== null ? [a, b] : null;
	}
	function setDriveView(v: Win | null): void {
		msView = v;
		const a = v && kmAtMs(v[0]);
		const b = v && kmAtMs(v[1]);
		let km: Win | null = null;
		if (trip && a != null && b != null) {
			const mid = (a + b) / 2;
			const half = Math.max(b - a, MIN_SPAN_KM) / 2;
			km = clampWindow(mid - half, mid + half, 0, trip.cum[trip.cum.length - 1]);
		}
		chartView = syncedView = km;
	}
	/** Whether a plain wheel scrolls Drive's rows (DriveChart). */
	let driveScrolls = true;
	/** The height of Drive's box, which its rows share. */
	let driveBoxH = 0;
	/** Drive's button for the other values, in the bar above; on a phone it follows the rows. */
	let moreValues: { label: string; toggle: () => void } | null = null;
	const takeMoreValues = (more: typeof moreValues) => (moreValues = more);
	/** The value Drive shows alone, kept from drive to drive; null = all rows. */
	let driveRow: string | null = null;
	/** Its buttons in the bar above. */
	let rowNav: RowNav | null = null;
	const takeRowNav = (nav: RowNav | null) => (rowNav = nav);
	// A followed window is scaled by the wheel and never left for another.
	$: chartZoomed =
		mode === 'drive'
			? msView !== null
			: chartView !== null && (mode !== 'speed' || panelMode === 'whole');
	function wholeChart(): void {
		if (mode === 'drive') setDriveView(null);
		else chartView = null;
	}
	// A new route drops the zoom; a live corridor's rebuilds are the same route.
	$: zoomKey = source === 'live' ? `live:${$followDevice}` : routeKey;
	let zoomedRoute = '';
	$: if (zoomKey !== zoomedRoute) {
		zoomedRoute = zoomKey;
		chartView = null;
		msView = null;
	}
	$: tripDetail.setChartView(
		source === 'trip' && mode === 'speed' ? chartView : null,
		statsParams('speed', hour, fold)
	);
	$: drawnTrip = $tripLine ?? $pointRoutePath;
	$: markerTrip = source === 'trip' && trip ? trip : null;

	// ── DeckGL layers ────────────────────────────────────────────────────────────
	// The planned route and the trip are MapWorkspace groups: both come from the
	// same stores /map draws them from ($routeLayerData, $pointRoutePath), so this
	// page declares them instead of drawing a second, flatter copy.
	//
	// What IS this page's own: the live fly-by corridor, which is geometry the
	// engine holds and nothing else has, and the two cursors. The cursors are the
	// point of the page, tying a place in the chart to a place on the map.
	// A live cursor is the newest fix itself: the corridor's geometry ends where it was
	// last built, the device does not.
	$: liveFix = source === 'live' && $fly.trail.length ? $fly.trail[$fly.trail.length - 1] : null;
	$: cursorPoint = liveFix
		? ((vehicle ? [vehicle.lng, vehicle.lat] : [liveFix.lon, liveFix.lat]) as [number, number])
		: markerKm != null
			? markerAt(markerKm, markerTrip, drawnTrip, activeCoords, activeCum)
			: null;
	// Apart from the configs below, which every hover rebuilds.
	// The trail ends where the followed vehicle is drawn, behind its newest fix: the
	// fixes it has passed, and from the last of them to it.
	$: vehicle =
		source === 'live' && $followPoint && $followPoint.key === $followDevice ? $followPoint : null;
	$: passedTs = vehicle ? vehicle.passedTs : Infinity;
	$: passedTrail = passedTs === Infinity ? $fly.trail : $fly.trail.filter((f) => f.t <= passedTs);
	$: flySegments = source === 'live' ? drivenSegments(passedTrail) : [];
	$: flyHead = vehicle && passedTrail.length ? [passedTrail[passedTrail.length - 1]] : [];
	$: deckLayerConfigs = [
		// The live trail in the track line's own speed colours, from the device's own
		// fixes, so it needs no corridor. The part ahead is the map's prediction layer.
		...drivenLineLayers('flyby-trail', flySegments),
		...drivenLineLayers(
			'flyby-head',
			flyHead.map((f) => ({
				idx: 0,
				path: [
					[f.lon, f.lat],
					[vehicle!.lng, vehicle!.lat]
				],
				speed: f.kmh
			}))
		),
		// No end marks: the drive is not over, and the device's own marker is at its end.
		...(flySegments.length
			? [chevronConfig('flyby-trail-chevrons', { data: flySegments, ends: false })]
			: []),
		...(cursorPoint ? [markerLayer('route-cursor-marker', cursorPoint, 'cursor')] : []),
		...(hoverPoint ? [markerLayer('route-hover-marker', hoverPoint, 'hover')] : [])
	];
</script>

<svelte:head>
	<title>KalaMaps - Insights · Route analysis</title>
</svelte:head>

<MapWorkspace
	devices={visibleDevices}
	serverNames={data.serverNames ?? {}}
	{prefs}
	{disabledCount}
	bind:t_start
	bind:t_end
	{initialViewState}
	layerConfigs={deckLayerConfigs}
	layers={{ tracks: 'auto', plannedRoute: src === 'route', pointRoute: src === 'device' }}
	trackColor="device"
	insightsMenuHref={TOOL.href}
	bind:insightsMenuOpen={menuOpen}
	insightsBusy={source !== null}
	{driveArriving}
	dock={source && !($isMobile && filtersOpen) ? chartDock : undefined}
	foldDriveCard
	filters={controlPanel}
	insightsPanel={controlPanel}
	filterSummary={src === 'device' ? filterSummary : undefined}
	bind:filtersOpen
	bind:viewport
	onmapready={attachMap}
	pointRouteLine={$tripLine}
/>

{#snippet filterSummary()}
	{source === 'live'
		? `${liveLabel} · live`
		: `${$selectedDevices.length} device${$selectedDevices.length === 1 ? '' : 's'} · ${dateText(t_start)} – ${dateText(t_end)}`}
{/snippet}

{#snippet controlPanel()}
	<InsightsPanel>
		<div class="cp-head">
			<div class="btn-group">
				<button class="btn" class:active={src === 'device'} on:click={() => setSrc('device')}
					>Device</button
				>
				<button class="btn" class:active={src === 'route'} on:click={() => setSrc('route')}
					>Route</button
				>
			</div>
			{#if src === 'device'}
				<span class="fhint"
					>Tick devices to draw their tracks, then click a track for its trip. Click a device to
					follow it live.</span
				>
			{:else if src === 'route' && !$routeInfo.length}
				<span class="fhint">Click the map to set the start, then the end.</span>
			{/if}
			{#if src === 'route' && !$isMobile}<RouteInfoPanel inline />{/if}
		</div>
		{#if src === 'device'}
			<!-- Docked edge to edge, as in the map sidebar. -->
			<DevicePanel
				devices={visibleDevices}
				serverNames={data.serverNames ?? {}}
				{prefs}
				{disabledCount}
				bind:t_start
				bind:t_end
			/>
		{/if}
	</InsightsPanel>
{/snippet}

{#snippet charts(inDock: boolean)}
	{#if speedChart}
		<!-- positionKm null: nothing is on this corridor, so no marker, no shading
		     and no section lit. bind:hoverKm keeps the map marker linked to the chart. -->
		<div class:dock-chart={inDock}>
			<FlyByPanel
				speedMarks={data.speedMarks}
				{corridor}
				{strip}
				sections={hasCursor ? sections : []}
				positionKm={cursorKm}
				speedKmh={cursorKmh}
				playback={source === 'live' ? fly.playback : null}
				trail={panelTrail}
				{clockOf}
				gapSpeed={panelGapSpeed}
				predictionFromKm={source === 'live' ? $fly.predictionFromKm : null}
				mode={panelMode}
				bind:hoverKm
				bind:view={chartView}
				fill={inDock}
				routeKey={zoomKey}
				onpick={pickKm}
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
				class:zoomed={chartView !== null}
				class:dragging={foldDragging}
				data-view-km={chartView ? `${chartView[0]},${chartView[1]}` : null}
				on:pointermove={onChartMove}
				on:pointerdown={onChartDown}
				on:pointerup={onChartUp}
				on:pointercancel={onChartUp}
				on:pointerleave={() => ((hoverKm = null), (hoverFoldY = null))}
				on:wheel|nonpassive={foldZoom.wheel}
				on:dblclick={foldZoom.reset}
			></canvas>
			{#if foldCell && hoverKm !== null}
				<div
					class="fold-tip"
					style:left="{foldTipAt.left}px"
					style:top="{foldTipAt.top}px"
					bind:offsetWidth={foldTipW}
					bind:offsetHeight={foldTipH}
				>
					<b>{hoverKm.toFixed(2)} km</b>
					<span class="k">·</span>
					{#if foldTs !== null}
						<b>{clockSecAt(foldTs)}</b>
						<span class="k">·</span>
					{/if}
					<b>{foldCell.when}</b>
					{#if foldCell.near}
						<span class="k">·</span> <b>{Math.round(foldCell.w).toLocaleString()}</b>
						{Math.round(foldCell.w) === 1 ? 'fix' : 'fixes'}
						<span class="k">(</span><b>{(foldCell.share * 100).toFixed(1)} %</b>
						<span class="k">of this position)</span>
					{:else}
						<span class="k">· no traffic history at this position</span>
					{/if}
				</div>
			{/if}
		</div>
	{:else if mode === 'drive' && driveView}
		<div class="drive-rows km-scroll" class:dock-chart={inDock} bind:clientHeight={driveBoxH}>
			{#if series}
				<DriveChart
					speedMarks={data.speedMarks}
					{series}
					bar={false}
					bind:scrolls={driveScrolls}
					fit={inDock ? driveBoxH : null}
					offerMore={$isMobile ? undefined : takeMoreValues}
					bind:openRow={driveRow}
					offerNav={takeRowNav}
					trip={driveView}
					cursor={driveAt}
					view={msView}
					onview={setDriveView}
					onhover={(ms) => (hoverKm = ms === null ? null : kmAtMs(ms))}
					onpick={drivePick}
				/>
			{:else if seriesFail && !seriesRetrying}
				<RetryNotice message={seriesFail} onretry={retrySeries} />
			{:else}
				<p class="muted">Loading the drive…</p>
			{/if}
		</div>
	{/if}
{/snippet}

{#snippet chartDock()}
	<div class="dock-bar" class:compact={$isMobile}>
		<div class="btn-group">
			<button
				class="btn"
				class:active={mode === 'speed'}
				on:click={() => (mode = 'speed')}
				title="Speed distribution per position along the route"
				>{$isMobile ? 'Speed' : 'Speed × distance'}</button
			>
			{#each FOLD_BUTTONS as b (b.fold)}
				<button
					class="btn"
					class:active={mode === 'fold' && fold === b.fold}
					on:click={() => ((mode = 'fold'), (fold = b.fold))}
					title={b.title}>{$isMobile ? b.short : b.label}</button
				>
			{/each}
			{#if driveView}
				<button
					class="btn"
					class:active={mode === 'drive'}
					on:click={() => (mode = 'drive')}
					title="This trip over time: speed and each value the device sent">Drive</button
				>
			{/if}
			<WholeButton
				label={mode === 'drive' ? 'Whole drive' : 'Whole route'}
				zoomed={chartZoomed}
				compact={$isMobile}
				ctrl={mode === 'drive' && driveScrolls}
				onclick={wholeChart}
			/>
			{#if mode === 'drive' && moreValues}
				<button type="button" class="more-values" on:click={moreValues.toggle}
					>{moreValues.label}</button
				>
			{/if}
			{#if mode === 'drive' && rowNav}
				<DriveNav {...rowNav} />
			{/if}
		</div>
		{#if mode === 'speed'}
			<!-- The live speed corridor is priced by the fly-by's own rebuild. -->
			{#if source !== 'live'}
				<select class="km-select" bind:value={hour} title="Hour filter">
					<option value={null}>All hours</option>
					{#each HOURS as h (h)}
						<option value={h}>{String(h).padStart(2, '0')}:00</option>
					{/each}
				</select>
			{/if}
			<button
				class="btn"
				class:active={smooth}
				on:click={() => (smooth = !smooth)}
				title="Gaussian display smoothing (data gaps stay unsmoothed)"
				>{$isMobile ? 'Smooth' : `Smooth ${smooth ? 'on' : 'off'}`}</button
			>
		{:else if mode === 'fold'}
			<button
				class="btn"
				class:active={foldSmooth}
				on:click={() => (foldSmooth = !foldSmooth)}
				title="Gaussian display smoothing over one bin, wrapping around the clock (data gaps stay unsmoothed)"
				>{$isMobile ? 'Smooth' : `Smooth ${foldSmooth ? 'on' : 'off'}`}</button
			>
		{/if}
		{#if hasCursor && speedChart}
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
			{#if $isMobile}
				<div class="dock-hint" class:off={chartZoomed}>
					<ZoomHint ctrl={mode === 'drive' && driveScrolls} />
				</div>
			{/if}
			{#if standingShown}
				<div class="status-row muted">
					{standingShown.name} stands. Its last drive, {driveStart(standingShown.from)}.
				</div>
			{/if}
			{#if source === 'live'}
				{#if $fly.error === NOT_MOVING}
					<div class="status-row"><span class="muted">{NOT_MOVING}</span></div>
				{:else if $fly.error === NO_TRACK || (!$fly.corridor && !$fly.error && $LiveData.positions?.[$followDevice ?? ''])}
					<div class="status-row muted"><TrackProgress trail={$fly.trail} /></div>
				{:else if $fly.error}
					<div class="status-error">{$fly.error}</div>
				{:else if $fly.corridor}
					<div class="status-ok">
						<span>{$fly.cellsMatched} of {$fly.cellsTotal} cells have data</span>
						<span>{$fly.corridor.routeKm.toFixed(1)} km</span>
						{#if $flyStatus.offRouteM > OFF_CORRIDOR_M}
							<span class="status-error"
								>{$flyStatus.offRouteM.toFixed(0)} m off corridor, rebuilding it</span
							>
						{:else if $flyStatus.building}
							<span class="muted">rebuilding</span>
						{/if}
						{#if mode === 'fold' && statsLoading}
							<span class="muted">loading the fold</span>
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
						<span>{route.distanceKm.toFixed(1)} km</span>
					{/if}
				</div>
			{/if}
		</div>
		{#if sourceInfo && !($isMobile && src === 'device' && $pointRouteStats)}
			<span class="dock-source">{sourceInfo}</span>
		{/if}
	</div>
	{@render charts(true)}
{/snippet}

<style>
	/* ── Controls (InsightsFrame panel; the filter bar on a phone) ── */
	.btn-group .btn,
	.dock-bar .btn {
		flex: 0 0 auto;
		padding: 6px 14px;
	}
	.cp-head {
		display: flex;
		flex-direction: column;
		gap: 12px;
		padding: 14px;
	}
	.cp-head .btn-group .btn {
		flex: 1 1 0;
	}
	.cp-head .fhint {
		padding: 0;
	}
	@media (width < 1024px) {
		.cp-head {
			padding: 0 0 10px;
		}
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
		gap: 6px;
	}
	.dock-bar.compact .btn {
		padding: 4px 8px;
		font-size: 11px;
	}
	.dock-bar.compact .dock-status {
		min-width: 0;
		font-size: 11px;
	}
	.dock-source {
		font-size: 12px;
		color: var(--km-text-3);
		white-space: nowrap;
	}
	/* On a phone the hint shares the status line. */
	.dock-bar.compact .dock-status {
		display: grid;
		grid-template-columns: auto minmax(0, 1fr);
		align-items: center;
		column-gap: 8px;
		flex: 1 0 100%;
	}
	.dock-bar.compact .dock-status > :global(*) {
		grid-column: 2;
	}
	.dock-bar.compact .dock-status > .dock-hint {
		grid-column: 1;
		grid-row: 1;
	}
	.dock-hint.off {
		visibility: hidden;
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
	/* Its height is what the bar leaves, whatever is in it: the rows share it, and
	   scroll in it once they are at their lowest. */
	.drive-rows {
		flex-basis: 0;
		overflow-y: auto;
	}
	.more-values {
		padding: 0 4px;
		background: none;
		border: none;
		color: var(--km-text-muted);
		font-size: 12px;
		text-decoration: underline;
		white-space: nowrap;
		cursor: pointer;
	}

	/* ── Controls ── */

	.btn-group {
		display: flex;
		gap: 4px;
	}
	/* A row's buttons go to a line of their own where the bar is full. */
	.dock-bar > .btn-group {
		flex-wrap: wrap;
		min-width: 0;
		max-width: 100%;
	}
	.btn {
		flex: 1;
		padding: 4px 0;
		background: var(--km-surface);
		color: var(--km-text-3);
		border: 1px solid var(--km-border);
		border-radius: 4px;
		cursor: pointer;
		font-size: 12px;
		transition: background 0.15s;
	}
	.btn.active {
		background: var(--km-accent);
		color: var(--km-on-accent);
		border-color: var(--km-accent);
	}
	.btn:hover:not(.active):not(:disabled) {
		background: var(--km-bg);
	}
	.btn:disabled {
		color: var(--km-text-faint-3);
		cursor: default;
	}

	/* ── Chart ── */
	.chart-wrap {
		position: relative;
		width: 100%;
	}
	.chart-canvas.zoomed {
		cursor: grab;
	}
	.chart-canvas.dragging {
		cursor: grabbing;
	}
	.fold-tip {
		position: absolute;
		pointer-events: none;
		background: var(--km-glass-tip);
		border: 1px solid var(--km-line-soft);
		border-radius: 4px;
		padding: 4px 8px;
		font-size: 11.5px;
		white-space: nowrap;
	}
	.fold-tip .k {
		color: var(--km-text-faint-3);
	}
	.chart-canvas {
		display: block;
		touch-action: none;
		width: 100%;
		height: 100%;
		border-radius: 4px;
		background: var(--km-surface-sunk);
	}

	/* ── Status ── */
	.status-row {
		display: flex;
		align-items: center;
		gap: 8px;
		font-size: 12px;
		color: var(--km-text-5);
	}
	.spinner {
		display: inline-block;
		width: 12px;
		height: 12px;
		border: 2px solid var(--km-border-strong);
		border-top-color: var(--km-accent);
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
		background: var(--km-surface);
		border-radius: 3px;
		overflow: hidden;
	}
	.bar-fill {
		height: 100%;
		background: var(--km-accent);
		transition: width 0.2s;
	}
	.status-ok {
		display: flex;
		justify-content: space-between;
		/* The live row's notes go to a second line whole where they do not fit. */
		flex-wrap: wrap;
		gap: 0 8px;
		font-size: 12px;
		color: var(--km-text-3);
	}
	.muted {
		color: var(--km-text-faint-3);
	}

	.status-error {
		font-size: 12px;
		color: var(--km-danger);
	}
</style>
