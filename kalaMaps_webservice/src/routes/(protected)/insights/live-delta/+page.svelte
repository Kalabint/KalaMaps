<script module lang="ts">
	import type { Fix } from '$lib/utils/flybyCorridor';
	import type { Ledger } from '$lib/utils/liveDelta';
	import type { Fix as GrooveFix, GrooveResult } from '$lib/utils/liveGroove';
	import type { RiverPoint } from '$lib/components/insights/LiveDeltaChart.svelte';

	// The hour is the newest fix's UTC hour (km_h3_agg.hour_of_day is UTC), so a
	// replayed drive is priced at its own hour, not at the wall clock's. One
	// function for every visit: the engine rebuilds when the statistics change.
	const deltaStats = (fix: Fix) => ({
		accel: true,
		hour: new Date(fix.t).getUTCHours(),
		hour_fallback: true
	});

	/** The drive as this page had it when left; `resets` says which trail it belongs to. */
	let kept: {
		resets: number;
		ledger: Ledger;
		grooveFixes: GrooveFix[];
		groove: GrooveResult | null;
		aheadRiver: RiverPoint[];
		back: { drive: number; departT: number | null } | null;
	} | null = null;
</script>

<script lang="ts">
	// A followed device on the move against all history on the road it
	// is on: the stretch behind (this drive vs the usual), the stretch ahead along
	// fuposta's predicted path (usual timing, projected arrival), the running
	// delta, and speed and acceleration now against the usual here. The fly-by
	// engine (route analysis's live source) feeds it; the maths is liveDelta.ts.
	import { onMount, onDestroy } from 'svelte';
	import { browser } from '$app/environment';
	import { get } from 'svelte/store';
	import { page } from '$app/stores';
	import {
		INSIGHTS_TOOLS,
		insightsMenuOnArrival,
		rememberInsightsTool,
		insightsMenuRequest
	} from '$lib/components/insights/tools';
	import { getInitialViewState } from '$lib/utils/viewStateUrl';
	import MapWorkspace from '$lib/components/map/MapWorkspace.svelte';
	import { isMobile, showDisabledDevices } from '$lib/stores/ui';
	import { LiveData, followDevice } from '$lib/stores/shared';
	import { deviceRefKey, parseDeviceRefKey } from '$lib/deviceRef';
	import {
		createLiveFeed,
		followedRow,
		followedName,
		followLinked,
		sharedFlyBy
	} from '$lib/utils/liveFollow';
	import {
		anchorPrediction,
		corridorEndKm,
		mergeByTime,
		NO_TRACK,
		NOT_MOVING
	} from '$lib/utils/flybyCorridor';
	import { setFuturePathHorizon } from '$lib/utils/future_path.js';
	import {
		drivenLineLayers,
		drivenSegments,
		predictionLayers,
		NO_DATA_COLOR
	} from '$lib/utils/trackLine';
	import { SPEED_SCALE_KMH, TURBO_GRADIENT } from '$lib/utils/colormap';
	import { markerLayer } from '$lib/utils/mapMarker';
	import {
		accelHere,
		accelSeries,
		advanceLedger,
		cellsFrom,
		clock,
		departureIn,
		displacementM,
		driveState,
		emptyLedger,
		kmAtTime,
		ledgerTotals,
		mmss,
		openPath,
		paceRatio,
		pathBetween,
		projectAhead,
		segmentsBetween,
		speedHere,
		standingShown,
		usualOver,
		whenAt,
		MIN_PIECE_COVER,
		type DriveState,
		type Piece,
		STOP_S,
		type Outlook
	} from '$lib/utils/liveDelta';
	import {
		aheadAnchors,
		anchorsFrom,
		askAgain,
		circDiff,
		clockAt,
		MIN_GROOVE_N,
		type Anchor as GrooveAnchor
	} from '$lib/utils/liveGroove';
	import { MIN_TRIP_EXTENT_M } from '$lib/shared/trips';
	import { LIVE_TRAIL_MAX_AGE_MS } from '$lib/shared/liveTrail';
	import { fetchBridge } from '$lib/utils/live/liveBackfill';
	import { USER_PREFS_DEFAULTS } from '$lib/userPrefs';
	import DevicePanel, { listDevices } from '$lib/components/map/DevicePanel.svelte';
	import InsightsPanel from '$lib/components/insights/InsightsPanel.svelte';
	import TrackProgress from '$lib/components/insights/TrackProgress.svelte';
	import LiveDeltaChart, { type Band } from '$lib/components/insights/LiveDeltaChart.svelte';
	import type { FrontendDevice } from '../../layout-helpers';
	import type { SessionUser } from '$lib/types';

	interface PageData {
		user: SessionUser;
		mapDefaults: { latitude: number; longitude: number; zoom: number };
		authorizedDevices?: FrontendDevice[];
		serverNames?: Record<string, string>;
	}
	export let data: PageData;

	/** Seconds the predicted path reaches ahead (fuposta's maximum). */
	const HORIZON_S = 300;

	const now = new Date();
	let t_start: Date = new Date(now.getFullYear() - 1, now.getMonth(), now.getDate());
	let t_end: Date = now;
	$: prefs = data.user?.prefs ?? USER_PREFS_DEFAULTS;
	$: ({ devices: visibleDevices, disabledCount } = listDevices(
		data.authorizedDevices ?? [],
		prefs,
		$showDisabledDevices
	));

	const TOOL = INSIGHTS_TOOLS.find((t) => t.href === '/insights/live-delta')!;
	let menuOpen = false;
	if (browser) {
		menuOpen = insightsMenuOnArrival(get(page).url, data.authorizedDevices ?? []);
		rememberInsightsTool(TOOL.href);
	}
	$: if (browser && $insightsMenuRequest > 0) {
		menuOpen = !menuOpen;
		insightsMenuRequest.set(0);
	}
	let filtersOpen = true;

	const initialViewState = getInitialViewState({
		longitude: data.mapDefaults.longitude,
		latitude: data.mapDefaults.latitude,
		zoom: data.mapDefaults.zoom,
		pitch: 0,
		bearing: 0
	});

	// ── The live source: route analysis's fly-by, asked for acceleration and the hour ──
	const fly = sharedFlyBy();
	const flyStatus = fly.status;
	const resumed = kept?.resets === fly.resets ? kept : null;
	let ledger: Ledger = resumed?.ledger ?? emptyLedger();
	const feed = createLiveFeed(fly, {
		statsBody: deltaStats,
		onDeviceChange: () => {
			ledger = emptyLedger();
			resetGroove();
		}
	});

	// Declared apart: with a module script, svelte-check moves a snippet that reads
	// an undeclared `$:` name out of this script.
	let liveLabel: string | null;
	/** The followed device's row: the one whose own (server, id) is the follow. */
	$: followed = followedRow(data.authorizedDevices, $followDevice);
	$: liveLabel =
		$followDevice !== null
			? (followedName(followed, $followDevice, $LiveData.devices) ??
				`Device ${parseDeviceRefKey($followDevice)?.deviceId ?? $followDevice}`)
			: null;

	// ── Derived: cells, the drive so far, now, ahead ───────────────────────────
	let cellsOf: unknown = null;
	let cells: ReturnType<typeof cellsFrom> = [];
	$: if ($fly.positions !== cellsOf) {
		cellsOf = $fly.positions;
		cells = cellsFrom($fly.positions, $fly.edges);
	}
	$: trail = $fly.trail;
	// On a drive or standing, from displacement over time: standing banks nothing,
	// shows no delta, prediction or verdict, and moving off starts a new ledger.
	let drive: DriveState = { moving: false, departT: null, arriveT: null };
	$: {
		// One block: the departure search is bounded by the ledger's start, and the
		// ledger moves on with the state found.
		drive = driveState(trail, ledger.startT ?? -Infinity);
		// Only on this page's own statistics: a banked piece is not priced again.
		if ($fly.corridor && $fly.accelEdges && trail.length > 1)
			ledger = advanceLedger(ledger, cells, trail, drive, corridorEndKm($fly.corridor));
	}
	$: moving = drive.moving;
	/** Axis km where the priced corridor ends; the chart's right edge, or the device if it has outrun it. */
	$: endKm = $fly.corridor ? corridorEndKm($fly.corridor) : 0;
	$: originKm = $fly.corridor?.originKm ?? 0;
	$: lastFix = trail.length ? trail[trail.length - 1] : null;

	/** From the ledger's end to the device: not a whole piece yet, counted in the totals. */
	$: open = (() => {
		if (!moving || !$fly.corridor || !lastFix || ledger.endT === null) return null;
		const fromKm = kmAtTime(trail, ledger.endT);
		if (fromKm === null || !(lastFix.km > fromKm)) return null;
		const km = lastFix.km - fromKm;
		const u = usualOver(cells, fromKm, lastFix.km);
		return {
			km,
			mineS: (lastFix.t - ledger.endT) / 1000,
			usualS: u.coveredKm >= km * MIN_PIECE_COVER ? (u.s / u.coveredKm) * km : null
		};
	})();
	$: totals = ledgerTotals(ledger, open);
	/** Standing: the drive before it, up to its arrival, if the ledger holds one. */
	$: lastDrive =
		!moving && drive.arriveT !== null && ledger.startT !== null
			? ledgerTotals(ledger, null, drive.arriveT)
			: null;
	$: pace = paceRatio(ledger.pieces);
	$: ahead =
		moving && $fly.corridor && $fly.predictionFromKm !== null
			? projectAhead(cells, $fly.positionKm, endKm, pace.ratio)
			: null;
	$: arrival = ahead && lastFix ? lastFix.t + ahead.projectedS * 1000 : null;
	$: deltaAtArrival = ahead ? totals.deltaS + (ahead.projectedS - ahead.usualS) : null;

	$: speedNow = $fly.corridor ? speedHere(cells, $fly.edges, $fly.positionKm, $fly.speedKmh) : null;
	$: accels = accelSeries(trail);
	$: accelLatest =
		accels.length && lastFix && lastFix.t - accels[accels.length - 1].t <= 2000
			? accels[accels.length - 1]
			: null;
	$: accelNow =
		moving && $fly.corridor && $fly.accelEdges
			? accelHere(cells, $fly.accelEdges, $fly.positionKm, accelLatest?.a ?? null)
			: null;
	/** Not on a drive, and the trail shows it; it needs a corridor, whose trail it reads. */
	$: standing = $followDevice !== null && !!$fly.corridor && standingShown(trail, drive);
	/**
	 * Nothing is known about the travel yet, so nothing is said about it: no fix, too
	 * little track for a corridor (the engine's 'not enough track yet'), or a corridor
	 * (a predicted path makes one early) on a trail that shows neither a drive nor a stop.
	 */
	$: waiting =
		$followDevice !== null &&
		($fly.corridor
			? !moving && !standing
			: !$fly.error || $fly.error === NO_TRACK || $fly.error === NOT_MOVING);
	$: hasFix = $followDevice !== null && !!$LiveData.positions?.[$followDevice];
	/** Since when; a device that never left in the trail has stood at least as long as the trail. */
	$: standingSince =
		drive.arriveT === null || !trail.length
			? '–'
			: drive.arriveT === trail[0].t
				? `${Math.round((trail[trail.length - 1].t - trail[0].t) / 60000)}+ min`
				: `since ${clock(drive.arriveT)}`;
	$: standingText = lastDrive
		? `last travel ${Math.abs(Math.round(lastDrive.deltaS))} s ${gainLoss(lastDrive.deltaS)} over ${lastDrive.km.toFixed(1)} km, ${lastDrive.km > 0 ? Math.round((100 * lastDrive.pricedKm) / lastDrive.km) : 0} % priced`
		: trail.length
			? `no travel in the last ${Math.round((trail[trail.length - 1].t - trail[0].t) / 60000)} min`
			: '';
	$: hourShare = cells.length ? cells.filter((c) => c.hour).length / cells.length : 0;
	$: fixHour = lastFix ? new Date(lastFix.t).getUTCHours() : null;

	// ── Groove: the drive against this device's own clock times on the path ────
	// The fly-by keeps TRAIL_KM of trail; the groove needs the drive from its start,
	// so the fixes are kept here from the drive's start on. Asked again per new anchor.
	// A ledger that began mid-drive (the trail is trimmed) has no departure: the
	// last hour is asked once for it, and the groove alone starts there.
	/** The answer for the ledger that started at `drive`. */
	let back: { drive: number; departT: number | null } | null = resumed?.back ?? null;
	let backAsked: number | null = back?.drive ?? null;
	let backCtl: AbortController | null = null;
	let grooveFixes: GrooveFix[] = resumed?.grooveFixes ?? [];
	let groove: GrooveResult | null = resumed?.groove ?? null;
	let grooveErr: string | null = null;
	/** The groove further on, at the places the last request named ahead. */
	let aheadRiver: RiverPoint[] = resumed?.aheadRiver ?? [];
	let grooveStart: number | null =
		(back && back.drive === resumed?.ledger.startT ? back.departT : null) ??
		resumed?.ledger.startT ??
		null;
	// Request bookkeeping, read only inside functions so that it re-runs no $: block:
	// one request at a time, the newest anchors asked for next.
	let grooveCtl: AbortController | null = null;
	let grooveAskedN = 0;
	/** Where the way ahead ended at the last request, km. */
	let grooveAskedToKm = -Infinity;
	let grooveWant: { key: string; anchors: GrooveAnchor[]; departed: boolean } | null = null;
	function dropGrooveRequest() {
		grooveCtl?.abort();
		grooveCtl = null;
		grooveWant = null;
		grooveAskedN = 0;
		grooveAskedToKm = -Infinity;
		groove = null;
		aheadRiver = [];
		grooveErr = null;
	}
	function dropBack() {
		backCtl?.abort();
		backCtl = null;
		back = null;
		backAsked = null;
	}
	function resetGroove() {
		dropGrooveRequest();
		dropBack();
		grooveFixes = [];
		grooveStart = null;
	}
	$: backT = back && back.drive === ledger.startT ? back.departT : null;
	$: grooveFrom = backT ?? ledger.startT;
	$: departed = backT !== null || ledger.departed;
	$: if (moving && $followDevice !== null && ledger.startT !== null && !ledger.departed)
		void askBack($followDevice, ledger.startT);
	async function askBack(ref: string, drive: number) {
		if (drive === backAsked) return;
		backCtl?.abort();
		const ctl = new AbortController();
		backCtl = ctl;
		backAsked = drive;
		try {
			const { positions } = await fetchBridge(
				`?device=${encodeURIComponent(ref)}&from=${Date.now() - LIVE_TRAIL_MAX_AGE_MS}`,
				ctl.signal
			);
			if (backCtl !== ctl || ledger.startT !== drive) return;
			const fixes = positions
				.filter((p) => deviceRefKey({ serverId: p.serverId, deviceId: p.deviceId }) === ref)
				.flatMap((p) =>
					p.fixTime && p.longitude != null && p.latitude != null
						? [{ t: Date.parse(p.fixTime), lon: p.longitude, lat: p.latitude }]
						: []
				)
				.sort((a, b) => a.t - b.t);
			const departT = departureIn(fixes, grooveFixes);
			if (departT !== null) {
				// Before `back`, whose start would otherwise find nothing earlier to keep.
				grooveFixes = mergeByTime(
					grooveFixes,
					fixes.filter((f) => f.t >= departT)
				);
				dropGrooveRequest();
			}
			back = { drive, departT };
		} catch {
			// The drive as held stays; this one is not asked again.
		}
	}
	$: if (grooveFrom !== grooveStart) {
		grooveStart = grooveFrom;
		dropGrooveRequest();
		if (grooveStart !== null) grooveFixes = grooveFixes.filter((f) => f.t >= grooveStart!);
	}
	// Merged by fix time: a backfilled stretch lands inside what is already kept.
	$: if (trail.length) {
		const merged = mergeByTime(
			grooveFixes,
			trail
				.filter((f) => grooveStart === null || f.t >= grooveStart)
				.map((f) => ({ t: f.t, lon: f.lon, lat: f.lat }))
		);
		if (merged.length !== grooveFixes.length) grooveFixes = merged;
	}
	$: grooveAnchors = moving && grooveStart !== null ? anchorsFrom(grooveFixes) : [];
	$: grooveKey = followed ? `${followed.serverId}:${followed.id}` : null;
	// Asked again with each anchor, and when the way ahead has grown.
	$: if (grooveKey && grooveAnchors.length >= 2)
		wantGroove(grooveKey, grooveAnchors, departed, outlook?.toKm ?? -Infinity);
	function wantGroove(key: string, anchors: GrooveAnchor[], departed: boolean, toKm: number) {
		if (!askAgain(anchors.length, grooveAskedN, toKm, grooveAskedToKm)) return;
		grooveWant = { key, anchors, departed };
		if (!grooveCtl) void askGroove();
	}
	async function askGroove() {
		if (!grooveWant) return;
		const { key, anchors, departed } = grooveWant;
		grooveWant = null;
		const ctl = new AbortController();
		grooveCtl = ctl;
		grooveAskedN = anchors.length;
		const onward = wayAhead(anchors[anchors.length - 1]);
		grooveAskedToKm = onward.length ? outlook!.toKm : -Infinity;
		try {
			const res = await fetch(`/api/groove?device=${encodeURIComponent(key)}`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ anchors, departed, ahead: onward }),
				signal: ctl.signal
			});
			if (!res.ok) throw new Error(`groove: HTTP ${res.status}`);
			const r = (await res.json()) as GrooveResult;
			if (grooveCtl === ctl) {
				groove = r;
				aheadRiver = (r.ahead ?? []).flatMap((p): RiverPoint[] => {
					const km = onward.find((a) => Math.abs(a.m - p.m) < 1)?.km;
					return km === undefined ? [] : [{ km, q1: p.q1S, mid: p.medS, q3: p.q3S, vals: p.vals }];
				});
				grooveErr = null;
			}
		} catch (e) {
			if (!ctl.signal.aborted) grooveErr = e instanceof Error ? e.message : String(e);
		} finally {
			if (grooveCtl === ctl) {
				grooveCtl = null;
				void askGroove();
			}
		}
	}
	/** The anchors from the latest driven one to where the chart's other rows end. */
	function wayAhead(from: GrooveAnchor) {
		const fromKm = kmAtTime(trail, from.t);
		if (fromKm === null || !outlook) return [];
		return aheadAnchors(
			from,
			fromKm,
			outlook.toKm,
			placeAt,
			(km) => whenAt(trail, outlook, km)?.t ?? null
		);
	}
	/** The groove's figure at the latest anchor: every member passed it. */
	$: grooveNow = groove?.points.length ? groove.points[groove.points.length - 1] : null;
	$: grooveText = (() => {
		if (grooveErr) return grooveErr;
		if (!groove) return grooveAnchors.length < 2 ? 'from the first 200 m of travel' : 'looking…';
		const g = groove.groove;
		if (g && grooveNow)
			return `groove ${minuteOfHour(g.minute)}, n ${g.n} · you started ${signedMmss(g.offsetS)} · at ${(grooveNow.m / 1000).toFixed(1)} km · its IQR ${Math.round(grooveNow.q3S - grooveNow.q1S)} s`;
		const tr = `${groove.traversals} past traversal${groove.traversals === 1 ? '' : 's'} of this path`;
		if (groove.reason === 'outside' && grooveAnchors.length) {
			const startS = (grooveAnchors[0].t / 1000) % 3600;
			const near = groove.grooves.reduce((a, b) =>
				Math.abs(circDiff(startS, b.minute * 60)) < Math.abs(circDiff(startS, a.minute * 60))
					? b
					: a
			);
			return `${tr}; you started ${minuteOfHour(startS / 60)}, ${Math.round(Math.abs(circDiff(startS, near.minute * 60)) / 60)} min off the nearest groove ${minuteOfHour(near.minute)} (n ${near.n})`;
		}
		return groove.reason === 'few-traversals'
			? `${tr}, a groove needs ${MIN_GROOVE_N}`
			: `${tr}, no start minute driven ${MIN_GROOVE_N}+ times`;
	})();

	// The spectrum: the groove's clocks per anchor and today's over them, on the
	// corridor's km (the trail's), so it shares the chart's axis; anchors off the
	// trail drop out.
	$: grooveCentreS = groove?.groove ? groove.groove.minute * 60 : null;
	$: river =
		grooveCentreS === null || !groove
			? []
			: groove.points.flatMap((p, k): RiverPoint[] => {
					const km = kmAtTime(trail, p.t);
					if (km === null) return [];
					const vals = groove!.tracks.flatMap((tr) => (tr[k] === null ? [] : [tr[k]!]));
					return [{ km, q1: p.q1S, mid: p.medS, q3: p.q3S, vals }];
				});
	// Past the last driven point only, and only while there is a way ahead.
	$: riverOn = outlook
		? aheadRiver.filter((p) => p.km > (river.at(-1)?.km ?? Infinity) && p.km <= outlook!.toKm)
		: [];
	/** Today's clock at each anchor and at the device now: live between requests. */
	$: riverToday =
		grooveCentreS === null
			? []
			: [...grooveAnchors, ...(lastFix ? [lastFix] : [])].flatMap((a) => {
					const km = kmAtTime(trail, a.t);
					return km === null
						? []
						: [{ km, v: clockAt(a.t, (grooveAnchors[0] ?? a).t, grooveCentreS!) }];
				});
	$: riverLabel = groove?.groove
		? `groove ${minuteOfHour(groove.groove.minute)}, n ${groove.groove.n}${riverOn.some((p) => p.km > $fly.positionKm) ? ' · ahead: your delay now' : ''}`
		: '';
	$: riverNote = groove?.groove ? null : `no groove: ${grooveText}`;

	// ── Chart series ────────────────────────────────────────────────────────────
	$: speedBand = cells
		.filter((c) => c.q10 !== null && c.q50 !== null && c.q90 !== null)
		.map((c) => ({ km0: c.km0, km1: c.km1, lo: c.q10!, mid: c.q50!, hi: c.q90! }) as Band);
	$: deltaSeries = (() => {
		let run = 0;
		const out: { km: number; v: number }[] = [];
		for (const p of moving ? ledger.pieces : []) {
			if (p.deltaS !== null) run += p.deltaS;
			const km = kmAtTime(trail, p.t1);
			if (km !== null) out.push({ km, v: run });
		}
		if (lastFix && open) out.push({ km: lastFix.km, v: totals.deltaS });
		return out;
	})();
	$: outlook = (
		ahead
			? {
					cells,
					fromKm: $fly.positionKm,
					toKm: endKm,
					ratio: pace.ratio,
					deltaS: totals.deltaS
				}
			: null
	) satisfies Outlook | null;

	// ── Map: the place the pointer is on in the chart ──────────────────────────
	// Behind the newest fix from the device's own fixes, past it from the corridor.
	let hoverKm: number | null = null;
	function placeAt(km: number): [number, number] | undefined {
		if (!lastFix || !$fly.corridor) return;
		if (km > lastFix.km)
			return km <= endKm ? pathBetween($fly.coords, $fly.cumM, km, km)[0] : undefined;
		if (km < trail[0].km) return;
		return pathBetween(
			trail.map((f): [number, number] => [f.lon, f.lat]),
			trail.map((f) => f.km * 1000),
			km,
			km
		)[0];
	}
	// trail and endKm are named so that a new fix or corridor moves the marker.
	$: hoverPoint = hoverKm !== null && trail && endKm >= 0 ? placeAt(hoverKm) : undefined;

	// ── Map: the drive so far coloured by its pace against the usual ────────────
	/** log2(mine / usual), ±LOG_SPAN saturates: green faster, amber usual, red slower. */
	const LOG_SPAN = 0.6;
	const NO_PACE = { mineS: 0, usualS: null };
	function paceColor(mine: number, usual: number | null): [number, number, number, number] {
		if (usual === null || !(usual > 0)) return NO_DATA_COLOR;
		const t = Math.max(-1, Math.min(1, Math.log2(mine / usual) / LOG_SPAN));
		const mix = (a: number[], b: number[], f: number) =>
			a.map((v, i) => Math.round(v + (b[i] - v) * f));
		const [r, g, b] =
			t < 0 ? mix([250, 204, 21], [34, 197, 94], -t) : mix([250, 204, 21], [239, 68, 68], t);
		return [r, g, b, 255];
	}
	// The stretch ahead is the corridor's own prediction, the one the chart, the
	// end marker and the arrival read, in predict-path's speeds from the build.
	// $futurePathData is refetched every MIN_MOVE_M (future_path.js) and the
	// corridor every REFRESH_M, so the map's prediction layer would draw a
	// different path beside these. It is cut at the newest fix by projection over
	// the whole predicted half, not by km: the geometry is older than the fix.
	$: aheadSegments =
		moving && lastFix && $fly.corridor && $fly.predictionFromKm !== null
			? anchorPrediction(
					segmentsBetween($fly.coords, $fly.cumM, $fly.predictedKmh, $fly.predictionFromKm, endKm),
					[lastFix.lon, lastFix.lat]
				)
			: [];
	$: endPoint =
		ahead && $fly.corridor ? pathBetween($fly.coords, $fly.cumM, endKm, endKm)[0] : null;
	// The banked pieces, then the stretch still open up to the newest fix, in the
	// pace of that stretch, or of the last piece while it has none (standing).
	let runs: Pick<Piece, 'mineS' | 'usualS' | 'path'>[];
	$: runs = [
		...ledger.pieces,
		{ ...(open ?? ledger.pieces.at(-1) ?? NO_PACE), path: openPath(ledger, trail) }
	];
	$: driveLayers = [
		// Coloured by the run's pace, so the speed the segments carry is unused.
		...drivenLineLayers(
			'live-delta-pieces',
			runs.flatMap((p, i) =>
				drivenSegments(p.path.map(([lon, lat]) => ({ lon, lat, kmh: 0 }))).map((s) => ({
					...s,
					idx: i
				}))
			),
			(d) => paceColor(runs[d.idx].mineS, runs[d.idx].usualS)
		),
		// Drawn as /map draws a prediction: speed colours, translucent. Turbo shares
		// greens, amber and reds with the pace colours; what tells the two apart is
		// the side of the device, the opacity, the end marker and the legend.
		...predictionLayers('live-delta-ahead', aheadSegments),
		...(endPoint ? [markerLayer('live-delta-arrival', endPoint, 'cursor')] : [])
	];
	// Apart from the rest: the pointer moves it without rebuilding the drive's lines.
	$: deckLayerConfigs = hoverPoint
		? [...driveLayers, markerLayer('live-delta-hover', hoverPoint, 'hover')]
		: driveLayers;

	// ── Formatting ──────────────────────────────────────────────────────────────
	const signedMmss = (s: number) => `${s >= 0 ? '+' : '−'}${mmss(s)}`;
	/** Minutes into the hour → ":mm:ss". */
	const minuteOfHour = (m: number) => {
		const s = Math.round((((m * 60) % 3600) + 3600) % 3600);
		return `:${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
	};
	const lateEarly = (s: number) => (Math.round(s) === 0 ? 'on groove' : s > 0 ? 'late' : 'early');
	const signedS = (s: number) => `${s >= 0 ? '+' : '−'}${Math.abs(Math.round(s))} s`;
	const gainLoss = (s: number) => (Math.round(s) === 0 ? 'on usual' : s > 0 ? 'lost' : 'gained');
	const pct = (p: number | null) => (p === null ? '–' : `p${Math.round(p * 100)}`);
	const ms2 = (a: number) => `${a >= 0 ? '+' : '−'}${Math.abs(a).toFixed(1)}`;

	$: speedText = speedNow
		? [
				`usual ${Math.round(speedNow.q50)} (${Math.round(speedNow.q10)}–${Math.round(speedNow.q90)})`,
				speedNow.pct === null ? 'you are standing' : `you ${pct(speedNow.pct)}`,
				`stopped here ${Math.round(speedNow.stopShare * 100)} %`,
				...(speedNow.hour ? ['this hour'] : [])
			].join(' · ')
		: 'no moving history at this spot';
	$: accelText = accelNow
		? [
				`usual ${ms2(accelNow.q10)} … ${ms2(accelNow.q90)}`,
				!accelLatest
					? 'no live value under 2 km/h'
					: accelNow.harder === null
						? ''
						: `harder than ${Math.round(accelNow.harder * 100)} % of ${accelLatest.a < 0 ? 'braking' : 'accelerating'} here`
			]
				.filter(Boolean)
				.join(' · ')
		: 'no acceleration history at this spot';

	// ── Lifecycle ───────────────────────────────────────────────────────────────
	let stopFeed = () => {};
	onMount(() => {
		setFuturePathHorizon(HORIZON_S);
		stopFeed = feed.start();
		// ?device=server:id, the app-wide device selection, is followed here unless a
		// device is followed already (the map's follow comes along).
		return followLinked(get(page).url, data.authorizedDevices ?? []);
	});
	onDestroy(() => {
		stopFeed();
		grooveCtl?.abort();
		grooveCtl = null;
		grooveWant = null;
		backCtl?.abort();
		backCtl = null;
		if (browser) {
			kept = { resets: fly.resets, ledger, grooveFixes, groove, aheadRiver, back };
			setFuturePathHorizon(null);
		}
	});
	$: if ($isMobile && $followDevice !== null) filtersOpen = false;
</script>

<svelte:head>
	<title>KalaMaps - Insights · Live delta</title>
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
	layers={{ tracks: 'off', plannedRoute: false, pointRoute: false, prediction: false }}
	insightsMenuHref={TOOL.href}
	bind:insightsMenuOpen={menuOpen}
	insightsBusy={$followDevice !== null}
	dock={$followDevice !== null && !($isMobile && filtersOpen) ? dock : undefined}
	filters={controlPanel}
	insightsPanel={controlPanel}
	filterSummary={summary}
	bind:filtersOpen
/>

{#snippet summary()}
	{liveLabel ? `${liveLabel} · live` : 'Pick a device to follow'}
{/snippet}

{#snippet controlPanel()}
	<InsightsPanel>
		<div class="cp-head">
			<span class="fhint"
				>Click a device to follow it. Its travel is compared with all history on the same road, in
				the same direction.</span
			>
		</div>
		<DevicePanel
			devices={visibleDevices}
			serverNames={data.serverNames ?? {}}
			{prefs}
			{disabledCount}
			bind:t_start
			bind:t_end
		/>
	</InsightsPanel>
{/snippet}

{#snippet dock()}
	<!-- km-scroll (app.css): the shared scrollbar, for when the band is shorter than the chart. -->
	<div class="ld km-scroll" data-testid="live-delta">
		<div class="ld-status">
			<span class="dev">{liveLabel} · live</span>
			{#if standing}
				<span class="muted">no travel now: no delta, prediction or verdict</span>
			{:else if waiting}
				{#if $fly.error === NOT_MOVING}
					<span class="muted">{NOT_MOVING}</span>
				{:else if hasFix || trail.length}
					<span class="muted"
						><TrackProgress {trail} metres={trail.length ? displacementM(trail) : 0} /></span
					>
				{:else}
					<span class="muted">waiting for the first fix</span>
				{/if}
			{:else if $fly.error}
				<span class="err">{$fly.error}</span>
			{:else}
				<span class="muted"
					>{$fly.cellsMatched} of {$fly.cellsTotal} cells with history · time of day {fixHour !==
					null
						? `${String(fixHour).padStart(2, '0')}h UTC`
						: ''}
					on {Math.round(hourShare * 100)} % of them, all hours elsewhere{$flyStatus.building
						? ' · rebuilding'
						: ''}</span
				>
			{/if}
			{#if $fly.corridor && moving}<span class="legend">
					<span class="lead">so far</span>
					<!-- theme-lint: data colour (legend of the delta colours on the map) -->
					<span class="sw" style="background:#22c55e"></span>faster
					<!-- theme-lint: data colour (legend of the delta colours on the map) -->
					<span class="sw" style="background:#facc15"></span>usual
					<!-- theme-lint: data colour (legend of the delta colours on the map) -->
					<span class="sw" style="background:#ef4444"></span>slower than usual, per 100 m on the map
					<!-- theme-lint: data colour (legend of the delta colours on the map) -->
					<span class="sw" style="background:#828282"></span>no history
					<span class="lead">ahead, translucent, to the end marker: predicted speed</span>
					0<span class="sw ramp" style="background:{TURBO_GRADIENT}"></span>{SPEED_SCALE_KMH}+ km/h
				</span>{/if}
		</div>

		{#if standing}
			<div class="ld-nums">
				<div class="num" data-k="state">
					<div class="k">Not moving</div>
					<div class="v">{standingSince}</div>
					<div class="s">{standingText}</div>
				</div>
				<div class="num" data-k="speed">
					<div class="k">Speed reported</div>
					<div class="v">{lastFix ? Math.round(lastFix.kmh) : '–'} <small>km/h</small></div>
					<div class="s">
						no {MIN_TRIP_EXTENT_M} m of travel in the last {STOP_S / 60} min, whatever the speed reads
					</div>
				</div>
			</div>
		{:else if $fly.corridor && !waiting}
			<div class="ld-nums">
				<!-- d. LIVE DELTA -->
				<div class="num" data-k="delta" data-start={ledger.startT}>
					<div class="k">So far</div>
					<div class="v" class:lost={totals.deltaS > 0.5} class:gained={totals.deltaS < -0.5}>
						{Math.abs(Math.round(totals.deltaS))} s <small>{gainLoss(totals.deltaS)}</small>
					</div>
					<div class="s">
						you {mmss(totals.mineS)} · usual {mmss(totals.usualS)} · {totals.km.toFixed(1)} km, {totals.km >
						0
							? Math.round((100 * totals.pricedKm) / totals.km)
							: 0} % priced
					</div>
				</div>
				<!-- The same drive against its own clock: when you are here vs when your groove is. -->
				<div class="num" data-k="groove">
					<div class="k">So far vs your groove</div>
					{#if groove?.groove && grooveNow}
						<div
							class="v"
							class:lost={grooveNow.delayS > 0.5}
							class:gained={grooveNow.delayS < -0.5}
						>
							{Math.abs(Math.round(grooveNow.delayS))} s
							<small>{lateEarly(grooveNow.delayS)}</small>
						</div>
					{:else}
						<div class="v muted">{groove ? 'no groove' : '–'}</div>
					{/if}
					<div class="s">{grooveText}</div>
				</div>
				<!-- c. LATER -->
				<div class="num" data-k="arrival">
					<div class="k">End of predicted path</div>
					{#if ahead && arrival !== null && deltaAtArrival !== null}
						<div class="v">{clock(arrival)}</div>
						<div class="s">
							{ahead.km.toFixed(1)} km ahead · usual {mmss(ahead.usualS)} · yours {mmss(
								ahead.projectedS
							)} · {signedS(deltaAtArrival)} there · {Math.round(ahead.coverage * 100)} % priced
						</div>
					{:else}
						<div class="v muted">–</div>
						<div class="s">no predicted path yet</div>
					{/if}
				</div>
				<!-- a/b. NOW: speed against the usual here -->
				<div class="num" data-k="speed">
					<div class="k">Speed now</div>
					<div class="v">{Math.round($fly.speedKmh)} <small>km/h</small></div>
					<div class="s">{speedText}</div>
				</div>
				<!-- e. ACC/DEC against the usual here -->
				<div class="num" data-k="accel">
					<div class="k">
						{accelLatest && accelLatest.a < 0 ? 'Braking now' : 'Acceleration now'}
					</div>
					<div class="v">
						{accelLatest ? ms2(accelLatest.a) : '–'} <small>m/s²</small>
					</div>
					<div class="s">{accelText}</div>
				</div>
				<div class="num small" data-k="pace">
					<div class="k">Pace</div>
					<div class="v">{pace.ratio.toFixed(2)}<small>× usual</small></div>
					<div class="s">
						last 2 km, moving stretches{pace.raw !== null ? ` (raw ${pace.raw.toFixed(2)})` : ''}
					</div>
				</div>
			</div>

			<LiveDeltaChart
				{speedBand}
				speed={trail.map((f) => ({ km: f.km, v: f.kmh }))}
				delta={deltaSeries}
				{trail}
				{outlook}
				bind:hoverKm
				positionKm={$fly.positionKm}
				aheadFromKm={$fly.predictionFromKm}
				{originKm}
				routeKm={Math.max(endKm, $fly.positionKm) - originKm}
				playback={fly.playback}
				river={[...river, ...riverOn]}
				{riverToday}
				{riverLabel}
				{riverNote}
				fill
			/>
		{/if}
	</div>
{/snippet}

<style>
	.cp-head {
		padding: 14px;
	}
	.fhint {
		font-size: 12px;
		color: var(--km-text-muted);
	}
	@media (max-width: 1023px) {
		.cp-head {
			padding: 0 0 10px;
		}
	}
	.ld {
		flex: 1 1 auto;
		display: flex;
		flex-direction: column;
		gap: 6px;
		min-height: 0;
		overflow-y: auto;
	}
	.ld-status {
		display: flex;
		flex-wrap: wrap;
		gap: 4px 12px;
		font-size: 12px;
		color: var(--km-text-3);
	}
	.ld-status .dev {
		font-weight: 600;
	}
	.ld-nums {
		display: grid;
		grid-template-columns: repeat(5, minmax(0, 1.2fr)) minmax(0, 0.8fr);
		gap: 6px 14px;
	}
	.num .k {
		font-size: 11px;
		color: var(--km-text-muted);
		text-transform: uppercase;
		letter-spacing: 0.03em;
	}
	.num .v {
		font-size: 22px;
		font-weight: 600;
		color: var(--km-text);
		line-height: 1.15;
		font-variant-numeric: tabular-nums;
	}
	.num.small .v {
		font-size: 16px;
	}
	.num .v small {
		font-size: 12px;
		font-weight: 400;
		color: var(--km-text-5);
	}
	.num .v.lost {
		color: var(--km-danger);
	}
	.num .v.gained {
		color: var(--km-ok-up);
	}
	.num .s {
		font-size: 11.5px;
		color: var(--km-text-5);
		font-variant-numeric: tabular-nums;
	}
	.legend {
		margin-left: auto;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px;
		font-size: 11px;
		color: var(--km-text-muted);
	}
	.legend .sw {
		display: inline-block;
		width: 10px;
		height: 10px;
		border-radius: 2px;
		margin-left: 6px;
		/* a swatch stands for a colour on the map and can be faint on a bright panel */
		outline: 1px solid var(--km-line-swatch);
	}
	.legend .lead {
		margin-left: 10px;
		color: var(--km-text-3);
	}
	.legend .sw.ramp {
		width: 48px;
		margin-right: 2px;
		margin-left: 2px;
	}
	.muted {
		color: var(--km-text-faint-2);
	}
	.err {
		color: var(--km-danger);
	}
	@media (max-width: 1023px) {
		.ld-nums {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
		.num .v {
			font-size: 18px;
		}
	}
</style>
