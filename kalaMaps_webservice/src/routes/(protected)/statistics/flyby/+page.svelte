<script lang="ts">
	/**
	 * Fly-by: the route-analysis corridor, windowed on a device that is moving.
	 *
	 * No planned route is needed. The corridor is the device's own recent track
	 * joined to /api/predict-path's forward integration, priced by one
	 * /api/route-stats call and rebuilt every REFRESH_M of movement. Between
	 * rebuilds the marker advances by snapping each fix onto the corridor already
	 * loaded, so the chart moves at fix rate while the network work stays rare.
	 */
	import { onMount, onDestroy } from 'svelte';
	import { browser } from '$app/environment';
	import BottomMenu from '$lib/components/BottomMenu.svelte';
	import FlyByPanel from '$lib/components/stats/FlyByPanel.svelte';
	import { percentileOfSpeed } from '$lib/components/stats/flyby';
	import { LiveData, followDevice, futurePathData } from '$lib/stores/shared';
	import { openTRCWebSocket } from '$lib/utils/live/traccar_ws';
	import { clearFuturePath, updateFuturePath } from '$lib/utils/future_path.js';
	import {
		buildFlyByState,
		emptyState,
		haversineM,
		rebuildReason,
		snapForward,
		trimTrail,
		OFF_CORRIDOR_M,
		type Fix
	} from '$lib/utils/flybyCorridor';
	import { KNOTS_TO_KMH } from '$lib/shared/units';
	import type { FrontendDevice } from '../../layout-helpers';

	export let data: { authorizedDevices?: FrontendDevice[] };

	// Follow is the pinned one: the device holds the middle and the corridor moves
	// under it. Section frames the stretch being travelled instead, which reads
	// better standing still than in motion.
	let mode: 'section' | 'follow' | 'whole' = 'follow';
	let state = emptyState();
	let building = false;
	let fixes: Fix[] = [];
	let lastBuiltAt: Fix | null = null;
	let snapIdx = 0;
	let offRouteM = 0;
	let lastFixT = 0;
	// The DEVICE's timestamp for whatever positionKm currently holds. The panel
	// interpolates on this, not on when the frame arrived here.
	let positionT = 0;
	// How far the corridor's own zero moved at the last rebuild, km. The device's
	// distance-along jumps by this much for standing still, so the panel subtracts
	// it rather than animating it. Everything left over is real travel.
	let rebaseKm = 0;
	let lastForcedT = 0;
	let shownDevice: number | null = null;

	$: positions = $LiveData.positions;
	// The socket names a device only in a `devices` frame, which Traccar sends on a
	// status change, so most ids never arrive with one and would read as "device N"
	// for the whole session. km_devices has them all, and the (protected) layout has
	// already fetched the ones this user may see.
	$: known = new Map((data.authorizedDevices ?? []).map((d) => [d.id, d.name]));
	$: names = new Map(
		Object.keys(positions)
			.map(Number)
			.map((id) => [id, known.get(id) ?? $LiveData.devices?.[id]?.name ?? `device ${id}`])
	);
	$: deviceIds = [...names.keys()].sort((a, b) => names.get(a)!.localeCompare(names.get(b)!));
	// Lowest id, not the first row: the list is ordered by name and that order
	// depends on which devices have reported so far.
	$: if (browser && $followDevice === null && deviceIds.length)
		followDevice.set(Math.min(...deviceIds));

	// Everything on this page is about one device: the trail, the corridor it was
	// priced from, the snap index into it and the shared prediction store. Picking
	// another device invalidates all of it at once.
	$: if (browser && $followDevice !== shownDevice) reset($followDevice);

	// Each live tick: remember the fix, keep the prediction warm, then either
	// advance along the corridor or rebuild it.
	$: if (browser && $LiveData && $followDevice !== null) onTick($followDevice);

	function reset(id: number | null) {
		shownDevice = id;
		fixes = [];
		lastBuiltAt = null;
		snapIdx = 0;
		offRouteM = 0;
		lastFixT = 0;
		positionT = 0;
		rebaseKm = 0;
		lastForcedT = 0;
		state = emptyState();
		clearFuturePath();
	}

	function onTick(deviceId: number) {
		const p = positions[deviceId];
		if (!p || p.longitude == null || p.latitude == null) return;
		const t = p.fixTime ? Date.parse(p.fixTime) : Date.now();
		if (t === lastFixT) return;
		lastFixT = t;

		const fix: Fix = {
			lon: p.longitude,
			lat: p.latitude,
			kmh: (p.speed ?? 0) * KNOTS_TO_KMH,
			t
		};
		fixes = trimTrail([...fixes, fix]);

		updateFuturePath({
			longitude: p.longitude,
			latitude: p.latitude,
			course: p.course,
			speed: p.speed
		});

		const moved = lastBuiltAt
			? haversineM(lastBuiltAt.lon, lastBuiltAt.lat, fix.lon, fix.lat)
			: Infinity;
		const snap = state.corridor
			? snapForward(state.coords, state.cumM, fix.lon, fix.lat, snapIdx)
			: null;
		const reason = rebuildReason({
			hasCorridor: state.corridor !== null,
			movedM: moved,
			offM: snap?.offM ?? null,
			sinceForcedMs: t - lastForcedT
		});

		if (!building && reason) {
			if (reason === 'off-corridor') lastForcedT = t;
			offRouteM = snap?.offM ?? 0;
			void rebuild(fix, snap?.km ?? null);
		} else if (snap) {
			snapIdx = snap.idx;
			offRouteM = snap.offM;
			positionT = t;
			state = { ...state, positionKm: snap.km, speedKmh: fix.kmh };
		}
	}

	async function rebuild(fix: Fix, wasKm: number | null) {
		building = true;
		try {
			// future_path.js stores segments as [from, to] pairs; the path is their
			// starts plus the final end.
			const segs = $futurePathData;
			const ahead: [number, number][] = segs.length
				? [
						...segs.map((s) => [s.path[0][0], s.path[0][1]] as [number, number]),
						[segs[segs.length - 1].path[1][0], segs[segs.length - 1].path[1][1]] as [number, number]
					]
				: [];
			const next = await buildFlyByState(trimTrail(fixes), ahead);
			if (next.corridor || next.error) {
				// Ticks keep arriving while the build is in flight, so the fix that
				// triggered it is no longer the newest one. Stamping with the trigger
				// sent positionT BACKWARDS past what the panel had already buffered,
				// which tripped its out-of-order guard and hard-placed the marker on
				// every rebuild: the jump went 3.25 px -> 11.81 px as that guard was
				// added. Measure the newest fix instead, on both corridors, so the
				// stamp only ever moves forward.
				const latest = fixes[fixes.length - 1] ?? fix;
				const before =
					state.corridor && latest !== fix
						? snapForward(state.coords, state.cumM, latest.lon, latest.lat, snapIdx).km
						: wasKm;
				state = next;
				if (next.corridor) {
					const after = snapForward(next.coords, next.cumM, latest.lon, latest.lat, 0);
					// One device, one instant, two coordinate systems: the difference is
					// the change of frame with the real travel already excluded.
					rebaseKm = before != null ? after.km - before : 0;
					next.positionKm = after.km;
					snapIdx = after.idx;
					positionT = latest.t;
				} else {
					rebaseKm = 0;
				}
				lastBuiltAt = fix;
			}
		} finally {
			building = false;
		}
	}

	$: col = state.corridor
		? Math.max(
				0,
				Math.min(
					state.corridor.grid.nCols - 1,
					Math.floor((state.positionKm * 1000) / state.corridor.colM)
				)
			)
		: 0;
	$: hasHistory = state.corridor ? state.corridor.stats.n[col] > 0 : false;
	$: p50Here = state.corridor && hasHistory ? state.corridor.stats.p50[col] : null;
	// Rank against the corridor from p10/p50/p90 rather than the CDF: the response
	// is not kept once the strip is baked, and three points place a speed well
	// enough to say faster or slower than usual.
	$: rank =
		state.corridor && hasHistory
			? percentileOfSpeed(
					[0, 0.1, 0.5, 0.9, 1],
					[
						0,
						state.corridor.stats.p10[col],
						state.corridor.stats.p50[col],
						state.corridor.stats.p90[col],
						state.corridor.topKmh
					],
					state.speedKmh
				)
			: null;

	onMount(() => {
		openTRCWebSocket();
	});
	onDestroy(() => {
		if (browser) followDevice.set(null);
	});
</script>

<svelte:head>
	<title>KalaMaps - Statistics · Fly-by</title>
</svelte:head>

<div class="page">
	<div class="bar">
		<div class="group">
			<span class="lbl">Device</span>
			<select bind:value={$followDevice}>
				{#each deviceIds as id (id)}
					<option value={id}>{names.get(id)}</option>
				{/each}
			</select>
		</div>
		<div class="group">
			<span class="lbl">Window</span>
			<button class:active={mode === 'section'} on:click={() => (mode = 'section')}>Section</button>
			<button class:active={mode === 'follow'} on:click={() => (mode = 'follow')}>Follow</button>
			<button class:active={mode === 'whole'} on:click={() => (mode = 'whole')}>Whole</button>
		</div>
		<div class="group muted">
			{#if state.error}
				<span class="err">{state.error}</span>
			{:else if state.corridor}
				<span>{state.cellsMatched} / {state.cellsTotal} cells have history</span>
				<span>· corridor {state.corridor.routeKm.toFixed(1)} km</span>
				{#if offRouteM > OFF_CORRIDOR_M}<span class="err"
						>· {offRouteM.toFixed(0)} m off corridor, rebuilding it</span
					>{/if}
				{#if building}<span>· rebuilding</span>{/if}
			{:else}
				<span>waiting for fixes…</span>
			{/if}
		</div>
	</div>

	<FlyByPanel
		corridor={state.corridor}
		strip={state.strip}
		sections={state.sections}
		positionKm={state.positionKm}
		{positionT}
		{rebaseKm}
		speedKmh={state.speedKmh}
		trail={state.trail}
		predictionFromKm={state.predictionFromKm}
		{mode}
		fill
	/>

	<div class="readout">
		<div class="ro">
			<span class="k">Speed</span><span class="v"
				>{Math.round(state.speedKmh)} <small>km/h</small></span
			>
		</div>
		<div class="ro">
			<span class="k">vs corridor</span>
			<span class="v">
				{#if rank != null && p50Here != null}
					p{Math.round(rank * 100)} <small>· p50 {Math.round(p50Here)}</small>
				{:else}
					<small>no history here</small>
				{/if}
			</span>
		</div>
		<div class="ro">
			<span class="k">Sections</span><span class="v">{state.sections.length}</span>
		</div>
		<div class="ro">
			<span class="k">Ahead</span>
			<span class="v">
				{#if state.predictionFromKm != null && state.corridor}
					{(state.corridor.routeKm - state.predictionFromKm).toFixed(1)}
					<small>km predicted</small>
				{:else}
					<small>track only</small>
				{/if}
			</span>
		</div>
	</div>

	<div class="nav">
		<BottomMenu anchored />
	</div>
</div>

<style>
	.page {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 10px;
		height: 100%;
		background: #161616;
		color: #ddd;
		font:
			13px/1.45 system-ui,
			sans-serif;
	}
	.bar {
		display: flex;
		gap: 14px;
		align-items: center;
		flex-wrap: wrap;
	}
	.group {
		display: flex;
		gap: 4px;
		align-items: center;
	}
	.lbl {
		color: #666;
		font-size: 11px;
		text-transform: uppercase;
		letter-spacing: 0.04em;
	}
	.muted {
		color: #888;
		font-size: 12px;
		gap: 6px;
	}
	.err {
		color: #f87171;
	}
	button,
	select {
		background: #2a2a2a;
		color: #ccc;
		border: 1px solid #444;
		border-radius: 4px;
		padding: 4px 9px;
		font-size: 12px;
		cursor: pointer;
		font-family: inherit;
	}
	button.active {
		background: #4a90e2;
		border-color: #4a90e2;
		color: #fff;
	}
	/* Four columns have to fit a phone: 412 CSS px leaves 368 inside the padding,
	   so the old 90 px minimum plus 18 px gaps pushed Ahead 24 px off-screen. */
	.readout {
		display: flex;
		flex-wrap: wrap;
		gap: 10px;
		background: #1e1e1e;
		border-radius: 5px;
		padding: 8px 12px;
	}
	.ro {
		display: flex;
		flex-direction: column;
		min-width: 80px;
	}
	.ro .k {
		color: #666;
		font-size: 10px;
		text-transform: uppercase;
		letter-spacing: 0.05em;
	}
	.ro .v {
		font-size: 16px;
		font-variant-numeric: tabular-nums;
	}
	.ro .v small {
		font-size: 11px;
		color: #888;
	}
	.nav {
		margin-top: auto;
	}
</style>
