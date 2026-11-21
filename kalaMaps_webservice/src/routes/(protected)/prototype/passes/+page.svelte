<!--
  PROTOTYPE: click a spot, list every drive that passed here in a time range.
  Own page by design (nothing here is wired into /map). The query is
  /api/passes (segment match on km_pruned, see storage/passes.ts); each pass
  comes with the whole drive it belongs to, and the list is trip-replay's
  drive list (DriveRows, one row per drive, passes of one run merged; a pass
  with no resolvable drive is left out and counted). Marks work as in
  trip-replay (driveMarks): a plain tap opens one drive through the point-route
  path (extent endpoint, then the track) and its TripLinks; a ctrl/cmd/shift
  tap, any tap while several are marked, or a slide over rows marks drives, and
  all marked drives are drawn, one layer each, and framed together.
-->
<script lang="ts">
	import { onDestroy, tick, untrack } from 'svelte';
	import { browser } from '$app/environment';
	import { subYears } from 'date-fns';
	import type maplibregl from 'maplibre-gl';
	import MapShell from '$lib/components/map/MapShell.svelte';
	import DeckGLOverlay from '$lib/components/map/DeckGLOverlay.svelte';
	import SidebarLayout from '$lib/components/SidebarLayout.svelte';
	import BottomMenu from '$lib/components/BottomMenu.svelte';
	import DevicePanel, { listDevices } from '$lib/components/map/DevicePanel.svelte';
	import PointRoutePanel from '$lib/components/map/PointRoutePanel.svelte';
	import DriveRows from '$lib/components/stats/DriveRows.svelte';
	import LoadSentinel from '$lib/components/stats/LoadSentinel.svelte';
	import DeviceTag from '$lib/components/stats/DeviceTag.svelte';
	import type { Drive } from '$lib/components/stats/DriveList.svelte';
	import { ViewportManager } from '$lib/utils/viewport/ViewportManager';
	import { getInitialViewState } from '$lib/utils/viewStateUrl';
	import { viewStateStore } from '$lib/stores/viewState';
	import { selectedDevices } from '$lib/stores/devices';
	import { showDisabledDevices } from '$lib/stores/ui';
	import {
		clearPointRoute,
		destroyPointRoute,
		frameTracks,
		pointRouteLoading,
		pointRoutePath,
		pointRouteStats,
		selectPointRoute
	} from '$lib/stores/pointRoute';
	import {
		buildTrackSegments,
		nearestSegmentPx,
		type TrackSegment
	} from '$lib/utils/follow/pathClick';
	import { casingLayer, coreLayer } from '$lib/utils/trackLine';
	import { markerLayer } from '$lib/utils/mapMarker';
	import { deviceCss } from '$lib/utils/deviceColor';
	import { deviceRefKey } from '$lib/deviceRef';
	import { applySweep, type DriveMarks } from '$lib/utils/driveMarks';
	import { FIT_ZOOM, fetchTrackWindow } from '$lib/utils/tripReplayApi';
	import { LodTrackLoader } from '$lib/utils/follow/trackLod';
	import { createBurstDebounce } from '$lib/utils/follow/refineScheduler';
	import type { TrackPoint, ZoomBracketRange } from '$lib/utils/follow/trackLod';
	import { USER_PREFS_DEFAULTS } from '$lib/userPrefs';
	import type { FrontendDevice } from '../../layout-helpers';
	import type { SessionUser } from '$lib/types';

	interface PageData {
		user: SessionUser;
		layerConfig: ZoomBracketRange[];
		devices: FrontendDevice[];
		serverNames?: Record<string, string>;
		mapDefaults: { latitude: number; longitude: number; zoom: number };
	}
	interface Pass {
		serverId: string;
		deviceId: number;
		first: string;
		last: string;
		kmh: number | null;
		/** The whole drive this pass belongs to; null when none could be resolved. */
		drive: Drive | null;
	}
	/** One list row: a drive, whichever passes of it were found. */
	interface Row extends Drive {
		/** deviceRefKey, as DriveRows' tag and keys read it. */
		device: string;
		key: string;
		serverId: string;
		deviceId: number;
		/** A time (epoch s) inside the pass: what opening the drive resolves it from. */
		at: number;
	}
	let { data }: { data: PageData } = $props();

	const PAGE = 50;
	/** The server caps the radius at 100 m (storage/passes.ts MAX_RADIUS_M); the input just mirrors it. */
	const RADIUS_MAX_M = 100;

	// ── Query inputs ──────────────────────────────────────────────────────────
	const now = new Date();
	let tStart = $state(subYears(now, 1));
	let tEnd = $state(now);
	let radius = $state(15);
	let allDevices = $state(false);
	let spot = $state<{ lng: number; lat: number } | null>(null);

	let prefs = $derived(data.user?.prefs ?? USER_PREFS_DEFAULTS);
	let listing = $derived(listDevices(data.devices, prefs, $showDisabledDevices));
	// First map surface fills the selection (devices.ts seedOnce); later ones leave it.
	$effect(() => {
		selectedDevices.seedOnce(
			listing.devices.map((d) => ({ serverId: d.serverId, deviceId: d.id }))
		);
	});

	// ── Result ────────────────────────────────────────────────────────────────
	let passes = $state<Pass[]>([]);
	let total = $state(0);
	let loading = $state(false);
	let error = $state<string | null>(null);
	/** Key of the drive open in the point-route panel. */
	let chosen = $state<string | null>(null);
	/** The marked drives, in the order marked. */
	let marks = $state<Row[]>([]);
	/** The marks as a slide in progress would leave them; null: no slide. */
	let preview = $state<Row[] | null>(null);

	const nameOf = (r: Row) =>
		data.devices.find((d) => d.serverId === r.serverId && d.id === r.deviceId)?.name ??
		`Device ${r.deviceId}`;
	const colorOf = (r: Row) => deviceCss(r);
	const tz = browser ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'UTC';

	// One row per drive: passes of the same run resolve to the same one.
	const rows = $derived.by(() => {
		const seen = new Set<string>();
		const out: Row[] = [];
		for (const p of passes) {
			if (!p.drive) continue;
			const device = deviceRefKey(p);
			const key = `${device}:${p.drive.startedAt}`;
			if (seen.has(key)) continue;
			seen.add(key);
			out.push({
				...p.drive,
				device,
				key,
				serverId: p.serverId,
				deviceId: p.deviceId,
				at: (Date.parse(p.first) + Date.parse(p.last)) / 2000
			});
		}
		return out.sort((a, b) => b.startedAt - a.startedAt);
	});
	const unresolved = $derived(passes.filter((p) => !p.drive).length);

	function query(offset: number, signal: AbortSignal): Promise<Response> {
		const q = new URLSearchParams({
			lng: String(spot!.lng),
			lat: String(spot!.lat),
			from: tStart.toISOString(),
			to: tEnd.toISOString(),
			radius_m: String(radius),
			tz,
			limit: String(PAGE),
			offset: String(offset)
		});
		// No device_ids = everything the viewer may see (authorizeDevices).
		if (!allDevices) q.set('device_ids', $selectedDevices.map(deviceRefKey).join(','));
		return fetch(`/api/passes?${q}`, { cache: 'no-store', signal });
	}

	let more: AbortController | null = null;
	// New spot, range, scope or radius (all read synchronously by query): a fresh first page.
	// A superseded request is aborted.
	$effect(() => {
		if (!spot) return;
		const noScope = !allDevices && $selectedDevices.length === 0;
		more?.abort();
		const ctl = new AbortController();
		more = ctl;
		error = null;
		chosen = null;
		marks = [];
		preview = null;
		if (noScope) {
			passes = [];
			total = 0;
			loading = false;
			return;
		}
		loading = true;
		(async () => {
			try {
				const res = await query(0, ctl.signal);
				if (!res.ok) throw new Error(`passes ${res.status}`);
				const body: { total: number; passes: Pass[] } = await res.json();
				passes = body.passes;
				total = body.total;
			} catch (e) {
				if (e instanceof Error && e.name === 'AbortError') return;
				passes = [];
				total = 0;
				error = e instanceof Error ? e.message : 'Lookup failed';
			} finally {
				if (more === ctl) loading = false;
			}
		})();
		return () => ctl.abort();
	});

	async function loadMore(): Promise<void> {
		const ctl = new AbortController();
		more = ctl;
		loading = true;
		try {
			const res = await query(passes.length, ctl.signal);
			if (!res.ok) throw new Error(`passes ${res.status}`);
			const body: { passes: Pass[] } = await res.json();
			passes = [...passes, ...body.passes];
		} catch (e) {
			if (!(e instanceof Error && e.name === 'AbortError'))
				error = e instanceof Error ? e.message : 'Lookup failed';
		} finally {
			if (more === ctl) loading = false;
		}
	}

	/** Opens the drive in the point-route panel: the extent endpoint resolves it from a time inside the pass. */
	function open(r: Row): void {
		chosen = r.key;
		void selectPointRoute(r.deviceId, r.serverId, r.at);
	}

	/** Takes `next` as the marks; the last one is the drive the panel shows. */
	function commitMarks(next: Row[]): void {
		marks = next;
		const last = next[next.length - 1];
		if (last && last.key !== chosen) open(last);
	}

	/** A tap: a modifier key or several marks toggle the row; otherwise it is the plain pick of one drive. */
	function tap(r: Row, e: MouseEvent): void {
		if (!(e.ctrlKey || e.metaKey || e.shiftKey || marks.length > 1)) {
			marks = [r];
			open(r);
			return;
		}
		commitMarks(applySweep(marks, [r], !marks.some((m) => m.key === r.key)));
	}

	let slideBase: Row[] | null = null;
	function slide(swept: Row[], on: boolean, end: boolean): void {
		slideBase ??= marks;
		const next = applySweep(slideBase, swept, on);
		if (!end) {
			preview = next;
			return;
		}
		slideBase = null;
		preview = null;
		commitMarks(next);
	}

	/** Marked rows show only with several (a single mark is the open row), or while sliding. */
	const driveMarks: DriveMarks<Row> = {
		on: (r) => {
			const shown = preview ?? (marks.length > 1 ? marks : []);
			return shown.some((m) => m.key === r.key);
		},
		tap,
		slide
	};

	function clearSpot(): void {
		spot = null;
		passes = [];
		total = 0;
		chosen = null;
		marks = [];
		clearPointRoute();
	}

	// ── Map ───────────────────────────────────────────────────────────────────
	const startView = () => ({
		longitude: data.mapDefaults.longitude,
		latitude: data.mapDefaults.latitude,
		zoom: data.mapDefaults.zoom,
		pitch: 0,
		bearing: 0
	});
	const initialViewState = browser ? getInitialViewState(startView()) : startView();
	$viewStateStore = initialViewState;

	let vm = $state<ViewportManager | null>(null);

	function setupMap(m: maplibregl.Map): () => void {
		map = m;
		vm = new ViewportManager(m, initialViewState, { engageZoomMin: 15 });
		m.getCanvas().style.cursor = 'crosshair';
		const onClick = (e: maplibregl.MapMouseEvent) => {
			const hit = driveAt(e);
			if (hit) void selectDrive(hit);
			else spot = { lng: e.lngLat.lng, lat: e.lngLat.lat };
		};
		m.on('click', onClick);
		// Camera settled: refine the marked drives to what the map shows (as trip-replay does).
		const onMoveEnd = () => refineScheduler.schedule();
		m.on('moveend', onMoveEnd);
		return () => {
			m.off('click', onClick);
			m.off('moveend', onMoveEnd);
			refineScheduler.cancel();
			map = null;
			vm?.destroy();
			vm = null;
		};
	}

	/** How near a click must be to a drawn line to pick its drive, px. */
	const PICK_PX = 8;

	/**
	 * The drive whose drawn line is nearest a click, if within PICK_PX: a CPU test
	 * over the segments already held per drive, so the lines stay unpickable and the
	 * map pays no picking while it moves. Several marks: the marked drives; else the
	 * open one.
	 */
	function driveAt(e: maplibregl.MapMouseEvent): string | null {
		const { x, y } = e.point;
		const at = e.lngLat;
		const m = e.target;
		const px = {
			lng: Math.abs(m.unproject([x + 1, y]).lng - at.lng),
			lat: Math.abs(m.unproject([x, y + 1]).lat - at.lat)
		};
		const cands: [string, TrackSegment[]][] =
			marks.length > 1
				? byBucket.flatMap((m) => [...m].map(([k, t]): [string, TrackSegment[]] => [k, t.segments]))
				: chosen && $pointRoutePath.length > 1
					? [[chosen, buildTrackSegments($pointRoutePath)]]
					: [];
		let best: string | null = null;
		let bestPx = PICK_PX;
		for (const [key, segs] of cands) {
			const d = nearestSegmentPx(segs, at, px);
			if (d <= bestPx) [best, bestPx] = [key, d];
		}
		return best;
	}

	/** A clicked line selects its drive: as opening its row (the marks stay), and the row scrolled into view. */
	async function selectDrive(key: string): Promise<void> {
		const r = rows.find((x) => x.key === key);
		if (!r) return;
		if (chosen !== key) open(r);
		await tick();
		document
			.querySelector(`button.row[data-key="${CSS.escape(key)}"]`)
			?.scrollIntoView({ block: 'nearest' });
	}

	// The marked drives, each through trip-replay's LOD loader: its whole window at
	// FIT_ZOOM is the skeleton, viewport patches refine what the map shows. A drive
	// stays loaded while it stays marked; unmarking aborts and drops it. Raw state:
	// a deep $state would proxy every point array, and each read would go through
	// the proxy. A drive's casing path and segments are built once, when its loader
	// emits. The drives are drawn in BUCKETS fixed bucket pairs of layers, not a
	// pair each (hundreds of marked drives made hundreds of layers, each costing
	// GL state work on every frame): a drive keeps its bucket by a hash of its key,
	// and an emit rebuilds only its bucket's data, so deck re-tessellates only that.
	const BUCKETS = 12;
	const bucketOf = (key: string) =>
		[...key].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 0) % BUCKETS;
	type Track = { base: TrackPoint[]; casing: number[][]; segments: TrackSegment[] };
	type Bucket = { casing: { path: number[][] }[]; core: TrackSegment[] };
	/** Each bucket's drives by key: an emit touches only its own bucket's map. */
	const byBucket = Array.from({ length: BUCKETS }, () => new Map<string, Track>());
	const trackOf = (key: string) => byBucket[bucketOf(key)].get(key);
	/** Bumped when a drive's first track lands or a drive is dropped: what the framing waits on. */
	let trackVersion = $state(0);
	let buckets = $state.raw<Bucket[]>(
		Array.from({ length: BUCKETS }, () => ({ casing: [], core: [] }))
	);
	// An emit marks its bucket dirty; the flush rebuilds the dirty buckets' layer data
	// once. A wave of responses (one patch per marked drive on each camera move)
	// lands ~18 emits a frame, and rebuilding per emit re-tessellated most buckets on
	// every frame of it. The flush runs after 200 ms without an emit, or at the latest
	// 1 s after the last one (createBurstDebounce): a wave of ~1.5 s costs a few
	// rebuilds per bucket, and the drives still fill in while it runs.
	const dirty = new Set<number>();
	const flusher = createBurstDebounce(flush, 200, 1000);

	function flush(): void {
		if (!dirty.size) return;
		buckets = buckets.map((x, i) => {
			if (!dirty.has(i)) return x;
			const mine = [...byBucket[i].values()];
			return {
				casing: mine.filter((t) => t.casing.length > 1).map((t) => ({ path: t.casing })),
				core: mine.flatMap((t) => t.segments)
			};
		});
		dirty.clear();
	}

	function setTrack(key: string, track: Track): void {
		const b = bucketOf(key);
		if (!byBucket[b].has(key)) trackVersion++;
		byBucket[b].set(key, track);
		dirty.add(b);
		flusher.schedule();
	}
	function dropTrack(key: string): void {
		const b = bucketOf(key);
		if (!byBucket[b].delete(key)) return;
		dirty.add(b);
		trackVersion++;
	}
	const loaders = new Map<string, { loader: LodTrackLoader; ctl: AbortController }>();
	let map: maplibregl.Map | null = null;
	const mapZoom = () => map?.getZoom() ?? 14;

	function refine(only?: LodTrackLoader): void {
		if (!map) return;
		const b = map.getBounds();
		const rect = { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() };
		for (const { loader } of only ? [{ loader: only }] : loaders.values())
			loader.requestVisible(rect, mapZoom());
	}
	const refineScheduler = createBurstDebounce(refine);

	function loadMarked(m: Row): void {
		const ctl = new AbortController();
		const from = new Date(m.startedAt);
		const to = new Date(m.endedAt);
		const loader = new LodTrackLoader({
			layerConfig: data.layerConfig,
			fetchWindow: (f, t, zoom, signal, bbox) =>
				fetchTrackWindow(m.deviceId, m.serverId, f, t, zoom, { signal, bbox }),
			onData: (pos, _detail, base) =>
				setTrack(m.key, {
					base,
					casing: pos.map((pt) => [pt.lng, pt.lat]),
					segments: buildTrackSegments(pos)
				})
		});
		loaders.set(m.key, { loader, ctl });
		fetchTrackWindow(m.deviceId, m.serverId, from, to, FIT_ZOOM, { signal: ctl.signal })
			.then((r) => {
				loader.seedOverview(r.positions, r.detail, from, to);
				refine(loader);
			})
			.catch((e) => {
				if (!(e instanceof Error && e.name === 'AbortError'))
					error = e instanceof Error ? e.message : 'Track failed';
			});
	}

	$effect(() => {
		const want = marks.length > 1 ? marks : [];
		untrack(() => {
			const keys = new Set(want.map((m) => m.key));
			for (const [k, { loader, ctl }] of loaders)
				if (!keys.has(k)) {
					ctl.abort();
					loader.destroy();
					loaders.delete(k);
				}
			// A drive leaves the map at once, not on the flush's schedule.
			for (const m of byBucket) for (const k of m.keys()) if (!keys.has(k)) dropTrack(k);
			flusher.cancel();
			flush();
			for (const m of want) if (!loaders.has(m.key)) loadMarked(m);
		});
	});

	// The marked drives, framed together once they are all in.
	let framedMarks = '';
	$effect(() => {
		const want = marks.length > 1 ? marks : [];
		void trackVersion;
		const paths = want.map((m) => trackOf(m.key)?.base ?? []);
		const sig = want.map((m) => m.key).join();
		if (vm && want.length && paths.every((p) => p.length > 1) && framedMarks !== sig) {
			framedMarks = sig;
			frameTracks(vm, paths, 0.1);
		}
		if (!want.length) framedMarks = '';
	});

	// A chosen pass was asked for: frame its drive once it has loaded (several marks: the marks framing above).
	let framed: unknown = null;
	$effect(() => {
		const path = $pointRoutePath;
		if (vm && marks.length < 2 && $pointRouteStats && path.length > 1 && framed !== path) {
			framed = path;
			frameTracks(vm, [path], 0.1);
		}
	});

	/**
	 * The open drive's casing and segments, which the highlight pair draws: with
	 * several marks the cached track of `chosen`, else the single open drive's
	 * path. Held by identity, so a layers rebuild does not re-tessellate it, and
	 * apart from the buckets, so selecting never touches their data.
	 */
	const selectedTrack = $derived.by(() => {
		if (marks.length > 1) {
			void buckets; // a flush may have replaced the track
			void trackVersion;
			// The card's clear leaves `chosen` set, but ends the highlight.
			const t = chosen && ($pointRouteStats || $pointRouteLoading) ? trackOf(chosen) : undefined;
			return t && t.casing.length > 1 ? t : null;
		}
		const path = $pointRoutePath;
		return path.length > 1
			? { casing: path.map((pt) => [pt.lng, pt.lat]), segments: buildTrackSegments(path) }
			: null;
	});
	const selected = $derived(
		selectedTrack && { casing: [{ path: selectedTrack.casing }], segments: selectedTrack.segments }
	);

	let layers = $derived([
		// Several marks: every casing under every core, the open drive's pair over them all.
		...(marks.length > 1
			? [
					...buckets.flatMap((b, i) =>
						b.casing.length ? [casingLayer(`passes-b${i}-casing`, b.casing)] : []
					),
					...buckets.flatMap((b, i) =>
						b.core.length ? [coreLayer(`passes-b${i}-core`, b.core)] : []
					)
				]
			: []),
		...(selected
			? [
					casingLayer('passes-selected-casing', selected.casing),
					coreLayer('passes-selected-core', selected.segments)
				]
			: []),
		...(spot
			? [
					{
						id: 'passes-radius',
						type: 'ScatterplotLayer',
						data: [{ position: [spot.lng, spot.lat] }],
						getPosition: (d: { position: [number, number] }) => d.position,
						radiusUnits: 'meters',
						getRadius: radius,
						filled: false,
						stroked: true,
						getLineColor: [255, 255, 255, 230],
						lineWidthMinPixels: 2,
						radiusMinPixels: 4,
						radiusMaxPixels: 2000,
						pickable: false
					},
					markerLayer('passes-spot', [spot.lng, spot.lat], 'origin')
				]
			: [])
	]);

	onDestroy(() => {
		flusher.cancel();
		for (const { loader, ctl } of loaders.values()) {
			ctl.abort();
			loader.destroy();
		}
		destroyPointRoute();
		clearPointRoute();
	});
</script>

<svelte:head><title>Passes (prototype)</title></svelte:head>

<MapShell {initialViewState} onmapready={setupMap}>
	{#snippet overlay(map)}
		{#if map}
			<DeckGLOverlay {map} layerConfigs={layers} picking={false} />
		{/if}
	{/snippet}

	<SidebarLayout panelOpen={true} scrollablePanel={true}>
		{#snippet header()}
			<div class="head">
				<span class="material-icons">pin_drop</span>
				<span class="sidebar-title">Passes here</span>
				<span class="proto">prototype</span>
			</div>
		{/snippet}

		{#snippet panel()}
			<DevicePanel
				devices={listing.devices}
				serverNames={data.serverNames ?? {}}
				{prefs}
				disabledCount={listing.disabledCount}
				bind:t_start={tStart}
				bind:t_end={tEnd}
				onpick={(ref) => selectedDevices.setAll([ref])}
				open={false}
			/>
			<div class="ctl">
				<label class="row">
					<input type="checkbox" bind:checked={allDevices} />
					<span>All devices I can see (not just the selected)</span>
				</label>
				<label class="row">
					<span>Radius</span>
					<input type="number" min="1" max={RADIUS_MAX_M} step="1" bind:value={radius} />
					<span>m (max {RADIUS_MAX_M})</span>
				</label>
			</div>

			<div class="result">
				{#if !spot}
					<p class="hint">Click the map to list the drives that passed there.</p>
				{:else}
					<div class="sum">
						<span>
							{#if loading && passes.length === 0}Searching…{:else}{total}
								{total === 1 ? 'pass' : 'passes'} here{/if}
						</span>
						<button class="link" onclick={clearSpot}>clear</button>
					</div>
					{#if !allDevices && $selectedDevices.length === 0}
						<p class="hint">Select a device, or tick all devices.</p>
					{/if}
					{#if error}<p class="err">{error}</p>{/if}
					{#if unresolved}
						<p class="hint">
							{unresolved}
							{unresolved === 1 ? 'pass' : 'passes'} without a resolvable drive left out.
						</p>
					{/if}
					<div class="list">
						<DriveRows
							drives={rows}
							isOpen={(r) => chosen === r.key}
							onselect={open}
							marks={driveMarks}
						>
							{#snippet tag(r)}
								<DeviceTag name={nameOf(r)} color={colorOf(r)} />
							{/snippet}
						</DriveRows>
					</div>
					<LoadSentinel
						load={loadMore}
						allowed={passes.length < total && !loading && !error}
						{loading}
						err={null}
						label={passes.length < total ? 'Load more passes' : null}
					/>
				{/if}
			</div>
		{/snippet}

		{#snippet dock()}
			<PointRoutePanel devices={data.devices} />
		{/snippet}

		{#snippet bottom()}
			<BottomMenu anchored />
		{/snippet}
	</SidebarLayout>
</MapShell>

<style>
	.head {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 0 4px;
	}
	.proto {
		margin-left: auto;
		font-size: 11px;
		color: #fbbf24;
		border: 1px solid #fbbf24;
		border-radius: 4px;
		padding: 0 5px;
	}
	.ctl {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 10px 12px;
		border-top: 1px solid #525252;
		font-size: 13px;
	}
	.row {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.ctl input[type='number'] {
		width: 64px;
		background: #1e1e1e;
		border: 1px solid #737373;
		border-radius: 4px;
		color: #fff;
		padding: 2px 6px;
	}
	.result {
		padding: 0 0 14px;
		font-size: 13px;
	}
	.hint {
		color: #a3a3a3;
		margin: 8px 0;
		padding: 0 12px;
	}
	.err {
		padding: 0 12px;
		color: #f87171;
	}
	.sum {
		display: flex;
		justify-content: space-between;
		align-items: baseline;
		margin: 6px 0;
		padding: 0 12px;
		font-weight: 600;
	}
	.link {
		background: none;
		border: none;
		color: #93c5fd;
		cursor: pointer;
		font-weight: 400;
	}
	/* Rows reach the panel's edges (its 16px padding), their text stays on the 12px inset of the lines above. */
	.list {
		--drive-bleed: 28px;
		margin: 0 -16px;
		padding: 0 28px;
		container-type: inline-size;
	}
</style>
