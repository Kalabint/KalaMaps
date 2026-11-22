<script lang="ts">
	// Prototype. A followed device on the move against all history on the road it
	// is on: the stretch behind (this drive vs the usual), the stretch ahead along
	// fuposta's predicted path (usual timing, projected arrival), the running
	// delta, and speed and acceleration now against the usual here. The fly-by
	// engine (route analysis's live source) feeds it; the maths is liveDelta.ts.
	import { onMount, onDestroy } from 'svelte';
	import { browser } from '$app/environment';
	import { get } from 'svelte/store';
	import { page } from '$app/stores';
	import {
		STATS_TOOLS,
		lastStatsTool,
		rememberStatsTool,
		statsMenuRequest
	} from '$lib/components/stats/tools';
	import { getInitialViewState } from '$lib/utils/viewStateUrl';
	import MapWorkspace from '$lib/components/map/MapWorkspace.svelte';
	import { isMobile, showDisabledDevices } from '$lib/stores/ui';
	import { urlSlice } from '$lib/utils/urlState';
	import { LiveData, followDevice, liveBridge } from '$lib/stores/shared';
	import { createFlyBy } from '$lib/utils/flybyEngine';
	import { setFuturePathHorizon } from '$lib/utils/future_path.js';
	import { predictionLayers, trackLineLayers, NO_DATA_COLOR } from '$lib/utils/trackLine';
	import { SPEED_SCALE_KMH } from '$lib/utils/colormap';
	import { TURBO_GRADIENT } from '$lib/utils/trafficLayer';
	import { markerLayer } from '$lib/utils/mapMarker';
	import {
		accelHere,
		accelSeries,
		advanceLedger,
		cellsFrom,
		driveState,
		emptyLedger,
		kmAtTime,
		ledgerTotals,
		paceRatio,
		pathBetween,
		projectAhead,
		segmentsBetween,
		speedHere,
		usualOver,
		MIN_PIECE_COVER,
		type DriveState,
		STOP_S,
		type Ledger
	} from '$lib/utils/liveDelta';
	import { parseDeviceRefKey } from '$lib/deviceRef';
	import { MIN_TRIP_EXTENT_M } from '$lib/shared/trips';
	import { USER_PREFS_DEFAULTS } from '$lib/userPrefs';
	import DevicePanel, { listDevices } from '$lib/components/map/DevicePanel.svelte';
	import StatsPanel from '$lib/components/stats/StatsPanel.svelte';
	import LiveDeltaChart, { type Band } from '$lib/components/stats/LiveDeltaChart.svelte';
	import type { FrontendDevice } from '../../layout-helpers';
	import type { SessionUser } from '$lib/types';

	interface PageData {
		user: SessionUser;
		mapDefaults: { latitude: number; longitude: number; zoom: number };
		authorizedDevices?: FrontendDevice[];
		serverNames?: Record<string, string>;
	}
	export let data: PageData;

	/** buildCorridorState's error for under MIN_CORRIDOR_KM of track. */
	const NO_TRACK = 'not enough track yet';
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

	const TOOL = STATS_TOOLS.find((t) => t.href === '/statistics/live-delta')!;
	let menuOpen = false;
	if (browser) {
		menuOpen = lastStatsTool() === null;
		rememberStatsTool(TOOL.href);
	}
	$: if (browser && $statsMenuRequest > 0) {
		menuOpen = !menuOpen;
		statsMenuRequest.set(0);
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
	// The hour is the newest fix's UTC hour (km_h3_agg.hour_of_day is UTC), so a
	// replayed drive is priced at its own hour, not at the wall clock's.
	const fly = createFlyBy({
		statsBody: (fix) => ({ accel: true, hour: new Date(fix.t).getUTCHours(), hour_fallback: true })
	});
	const flyStatus = fly.status;
	let flyDevice: number | null = null;
	let seeded = false;
	let ledger: Ledger = emptyLedger();

	$: if (browser && $followDevice !== flyDevice) {
		flyDevice = $followDevice;
		fly.reset();
		seeded = false;
		ledger = emptyLedger();
	}
	$: if (browser && !seeded && flyDevice !== null && $liveBridge.length) {
		seeded = true;
		fly.seed($liveBridge.filter((p) => p.deviceId === flyDevice));
	}
	$: if (browser && $LiveData && $followDevice !== null)
		fly.tick($LiveData.positions[$followDevice]);

	$: liveLabel =
		$followDevice !== null
			? (data.authorizedDevices?.find((d) => d.id === $followDevice)?.name ??
				$LiveData.devices?.[$followDevice]?.name ??
				`Device ${$followDevice}`)
			: null;

	// ── Derived: cells, the drive so far, now, ahead ───────────────────────────
	let cellsOf: unknown = null;
	let cells: ReturnType<typeof cellsFrom> = [];
	$: if ($fly.positions !== cellsOf) {
		cellsOf = $fly.positions;
		cells = cellsFrom($fly.positions, $fly.edges);
	}
	$: trail = $fly.trail;
	$: geom = { coords: $fly.coords, cumM: $fly.cumM };
	// On a drive or standing, from displacement over time: standing banks nothing,
	// shows no delta, prediction or verdict, and moving off starts a new ledger.
	let drive: DriveState = { moving: false, departT: null, arriveT: null };
	$: {
		// One block: the departure search is bounded by the ledger's start, and the
		// ledger moves on with the state found.
		drive = driveState(trail, ledger.startT ?? -Infinity);
		if ($fly.corridor && trail.length > 1)
			ledger = advanceLedger(ledger, cells, trail, geom, drive);
	}
	$: moving = drive.moving;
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
			? projectAhead(cells, $fly.positionKm, $fly.corridor.routeKm, pace.ratio)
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
	/** Not on a drive, by driveState: it needs a corridor, whose trail it reads. */
	$: standing = $followDevice !== null && !!$fly.corridor && !moving;
	/**
	 * No corridor yet: no fix, or too little track for one (the engine's 'not enough
	 * track yet', under MIN_CORRIDOR_KM of trail and prediction). Nothing is known
	 * about the travel then, so nothing is said about it.
	 */
	$: waiting = $followDevice !== null && !$fly.corridor && (!$fly.error || $fly.error === NO_TRACK);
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

	// ── Chart series ────────────────────────────────────────────────────────────
	$: speedBand = cells
		.filter((c) => c.q10 !== null && c.q50 !== null && c.q90 !== null)
		.map((c) => ({ km0: c.km0, km1: c.km1, lo: c.q10!, mid: c.q50!, hi: c.q90! }) as Band);
	$: accelBand = $fly.accelEdges
		? cells.flatMap((c) => {
				const h = accelHere(cells, $fly.accelEdges!, (c.km0 + c.km1) / 2, null);
				return h ? [{ km0: c.km0, km1: c.km1, lo: h.q10, mid: h.q50, hi: h.q90 }] : [];
			})
		: [];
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
	$: projection =
		ahead && $fly.corridor
			? {
					km0: $fly.positionKm,
					v0: totals.deltaS,
					km1: $fly.corridor.routeKm,
					v1: deltaAtArrival!
				}
			: null;

	// ── Map: the drive so far coloured by its pace against the usual ────────────
	/** log2(mine / usual), ±LOG_SPAN saturates: green faster, amber usual, red slower. */
	const LOG_SPAN = 0.6;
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
	// different path beside these.
	$: aheadSegments =
		moving && $fly.corridor && $fly.predictionFromKm !== null
			? segmentsBetween(
					$fly.coords,
					$fly.cumM,
					$fly.predictedKmh,
					$fly.positionKm,
					$fly.corridor.routeKm
				)
			: [];
	$: endPoint =
		ahead && $fly.corridor
			? pathBetween($fly.coords, $fly.cumM, $fly.corridor.routeKm, $fly.corridor.routeKm)[0]
			: null;
	$: deckLayerConfigs = [
		...(ledger.pieces.length
			? trackLineLayers({
					idPrefix: 'live-delta-pieces',
					casingPath: ledger.pieces.flatMap((p) => p.path),
					segments: ledger.pieces.map((p, i) => ({ idx: i, path: p.path, speed: 0 })),
					getColor: (d) => paceColor(ledger.pieces[d.idx].mineS, ledger.pieces[d.idx].usualS)
				})
			: []),
		// Drawn as /map draws a prediction: speed colours, translucent. Turbo shares
		// greens, amber and reds with the pace colours; what tells the two apart is
		// the side of the device, the opacity, the end marker and the legend.
		...predictionLayers('live-delta-ahead', aheadSegments),
		...(endPoint ? [markerLayer('live-delta-arrival', endPoint, 'cursor')] : [])
	];

	// ── Formatting ──────────────────────────────────────────────────────────────
	const clock = (ms: number) =>
		new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
	const mmss = (s: number) => {
		const a = Math.round(Math.abs(s));
		return `${Math.floor(a / 60)}:${String(a % 60).padStart(2, '0')}`;
	};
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
	const tripUrl = urlSlice('trip');
	onMount(() => {
		setFuturePathHorizon(HORIZON_S);
		// ?device=server:id, the app-wide device selection, follows that device here.
		const key = tripUrl.read(get(page).url).device;
		const ref = key ? parseDeviceRefKey(key) : null;
		if (ref && (data.authorizedDevices ?? []).some((d) => d.id === ref.deviceId))
			followDevice.set(ref.deviceId);
	});
	onDestroy(() => {
		fly.destroy();
		if (browser) setFuturePathHorizon(null);
	});
	$: if ($isMobile && $followDevice !== null) filtersOpen = false;
</script>

<svelte:head>
	<title>KalaMaps - Statistics · Live delta (prototype)</title>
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
	statsMenuHref={TOOL.href}
	bind:statsMenuOpen={menuOpen}
	statsBusy={$followDevice !== null}
	dock={$followDevice !== null && !($isMobile && filtersOpen) ? dock : undefined}
	filters={controlPanel}
	statsPanel={controlPanel}
	filterSummary={summary}
	bind:filtersOpen
/>

{#snippet summary()}
	{liveLabel ? `${liveLabel} · live` : 'Pick a device to follow'}
{/snippet}

{#snippet controlPanel()}
	<StatsPanel>
		<div class="cp-head">
			<span class="proto">Prototype</span>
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
	</StatsPanel>
{/snippet}

{#snippet dock()}
	<div class="ld" data-testid="live-delta">
		<div class="ld-status">
			<span class="dev">{liveLabel} · live</span>
			{#if standing}
				<span class="muted">no travel now: no delta, prediction or verdict</span>
			{:else if waiting}
				<span class="muted"
					>{hasFix ? 'waiting for enough track' : 'waiting for the first fix'}</span
				>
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
					<span class="sw" style="background:#22c55e"></span>faster
					<span class="sw" style="background:#facc15"></span>usual
					<span class="sw" style="background:#ef4444"></span>slower than usual, per 100 m on the map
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
		{:else if $fly.corridor}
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
				{accelBand}
				speed={trail.map((f) => ({ km: f.km, v: f.kmh }))}
				accel={accels.map((p) => ({ km: p.km, v: p.a }))}
				delta={deltaSeries}
				{projection}
				positionKm={$fly.positionKm}
				aheadFromKm={$fly.predictionFromKm}
				routeKm={$fly.corridor.routeKm}
			/>
		{/if}
	</div>
{/snippet}

<style>
	.cp-head {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 14px;
	}
	.proto {
		align-self: flex-start;
		font-size: 11px;
		text-transform: uppercase;
		letter-spacing: 0.05em;
		padding: 2px 8px;
		border-radius: 3px;
		background: #7c3aed;
		color: #fff;
	}
	.fhint {
		font-size: 12px;
		color: #999;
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
		color: #ccc;
	}
	.ld-status .dev {
		font-weight: 600;
	}
	.ld-nums {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1.2fr)) minmax(0, 0.8fr);
		gap: 6px 14px;
	}
	.num .k {
		font-size: 11px;
		color: #999;
		text-transform: uppercase;
		letter-spacing: 0.03em;
	}
	.num .v {
		font-size: 22px;
		font-weight: 600;
		color: #eee;
		line-height: 1.15;
		font-variant-numeric: tabular-nums;
	}
	.num.small .v {
		font-size: 16px;
	}
	.num .v small {
		font-size: 12px;
		font-weight: 400;
		color: #aaa;
	}
	.num .v.lost {
		color: #f87171;
	}
	.num .v.gained {
		color: #4ade80;
	}
	.num .s {
		font-size: 11.5px;
		color: #aaa;
		font-variant-numeric: tabular-nums;
	}
	.legend {
		margin-left: auto;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px;
		font-size: 11px;
		color: #999;
	}
	.legend .sw {
		display: inline-block;
		width: 10px;
		height: 10px;
		border-radius: 2px;
		margin-left: 6px;
	}
	.legend .lead {
		margin-left: 10px;
		color: #ccc;
	}
	.legend .sw.ramp {
		width: 48px;
		margin-right: 2px;
		margin-left: 2px;
	}
	.muted {
		color: #777;
	}
	.err {
		color: #f87171;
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
