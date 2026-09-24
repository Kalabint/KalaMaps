<!-- H3 Stats Heatmap page -->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import { beforeNavigate } from '$app/navigation';
	import maplibregl from 'maplibre-gl';
	import { browser } from '$app/environment';
	import DeckGLOverlay from '$lib/components/map/DeckGLOverlay.svelte';
	import { ViewportManager } from '$lib/utils/viewport/ViewportManager';
	import '$lib/utils/live/deviceFollower'; // wake-lock on follow (side-effect)
	import MapShell from '$lib/components/map/MapShell.svelte';
	import { getInitialViewState, flushViewStateToUrl } from '$lib/utils/viewStateUrl';
	import { get } from 'svelte/store';
	import { viewStateStore } from '$lib/stores/viewState';
	import { turboColor } from '$lib/utils/colormap';
	import { PrefetchManager, buildTileUrls } from '$lib/utils/h3Prefetch';
	import { currentDeckTiles } from '$lib/utils/tileCache';
	import type { SessionUser } from '$lib/types';
	import BottomMenu from '$lib/components/BottomMenu.svelte';
	import TopBar from '$lib/components/TopBar.svelte';
	import SidebarLayout from '$lib/components/SidebarLayout.svelte';
	import StatsMenuSheet from '$lib/components/stats/StatsMenuSheet.svelte';
	import {
		STATS_TOOLS,
		lastStatsTool,
		rememberStatsTool,
		statsMenuRequest
	} from '$lib/components/stats/tools';

	import {
		selectedTimeBin,
		selectedDirectionBin,
		colorMode,
		extruded,
		collapseMode,
		speedFloor,
		speedCeil,
		accelThresh
	} from '$lib/stores/h3HeatmapStore';
	import CellInspectorCard from '$lib/components/stats/CellInspectorCard.svelte';
	import {
		dirResolution,
		type CellScalars,
		type DirBin
	} from '$lib/components/stats/cellInspector';

	interface PageData {
		user: SessionUser;
		mapDefaults: { latitude: number; longitude: number; zoom: number };
		h3Mode: 'heavy' | 'light';
	}
	export let data: PageData;

	// The collapse-mode store outlives navigation; if it holds the heavy-only
	// Week mode while the ingest runs light, snap to the closest real view.
	$: if (browser && data.h3Mode !== 'heavy' && $collapseMode === 'none') collapseMode.set('day');

	// ── Time label ───────────────────────────────────────────────────────────
	const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
	const DAY_KEYS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];

	// ── Week mode state (collapse=none) ──────────────────────────────────────
	let selectedDay = 0; // 0=Mon … 6=Sun
	let hourBin = 0; // 0–23

	// v2 speed-band sliders: live during drag (label), commit to the store on release.
	let floorInput = 0;
	let ceilInput = 200;
	// v2 accel severity threshold (m/s²), same commit-on-release pattern.
	let threshInput = 2.5;

	/**
	 * Week-mode bin order: all 7 days at the selected hour first, then spread
	 * outward symmetrically (±1h all days, ±2h all days, …).
	 * This ensures the currently-visible hour column loads before off-hours.
	 */
	function weekWarmOrder(h: number): number[] {
		const seen = new Set<number>();
		const order: number[] = [];
		for (let dh = 0; dh < 24; dh++) {
			for (const offset of dh === 0 ? [0] : [dh, -dh]) {
				const hh = (((h + offset) % 24) + 24) % 24;
				for (let d = 0; d < 7; d++) {
					const bin = d * 24 + hh;
					if (!seen.has(bin)) {
						seen.add(bin);
						order.push(bin);
					}
				}
			}
		}
		return order;
	}

	// Drive selectedTimeBin from day+hour when in week mode
	$: if ($collapseMode === 'none') selectedTimeBin.set(selectedDay * 24 + hourBin);
	// Clamp when switching from week→day mode
	$: if ($collapseMode === 'day' && $selectedTimeBin > 23)
		selectedTimeBin.set($selectedTimeBin % 24);

	// ── Panel / pane state ───────────────────────────────────────────────────
	let statsOpen = true;
	let thresholdsOpen = false;

	// ── Tool menu (the statistics landing IS this menu) ──────────────────────
	const TOOL = STATS_TOOLS.find((t) => t.href === '/statistics/heatmap')!;
	// First-ever visit: no remembered tool → open on the menu; afterwards land
	// straight in the tool (back arrow / title re-opens the menu inline).
	let menuOpen = false;
	if (browser) {
		menuOpen = lastStatsTool() === null;
		rememberStatsTool(TOOL.href);
	}
	// Bottom-nav "Statistics" while already here = TOGGLE the tool sheet.
	$: if (browser && $statsMenuRequest > 0) {
		menuOpen = !menuOpen;
		if (menuOpen) statsOpen = true;
		statsMenuRequest.set(0);
	}
	$: panelOpen = statsOpen || thresholdsOpen;

	function toggleStats() {
		statsOpen = !statsOpen;
		if (statsOpen) thresholdsOpen = false;
	}
	function toggleThresholds() {
		thresholdsOpen = !thresholdsOpen;
		if (thresholdsOpen) statsOpen = false;
	}

	// ── Play ─────────────────────────────────────────────────────────────────
	let playing = false;
	let playInterval: ReturnType<typeof setInterval> | null = null;

	function togglePlay() {
		if (playing) stopPlay();
		else startPlay();
	}

	// Player render-gate: deck reports the current bin's tiles loaded via
	// onViewportLoad; a fixed interval outran the layer rebuild and bins never
	// painted. The rAF hop guarantees at least one presented frame per bin.
	let binRendered = true;
	function onViewportLoad() {
		requestAnimationFrame(() => {
			binRendered = true;
		});
	}

	function startPlay() {
		playing = true;
		binRendered = true;
		if ($collapseMode === 'none') {
			// Advance through days (7 steps), gated on the previous day being painted
			playInterval = setInterval(() => {
				if (!binRendered) return;
				const nextDay = (selectedDay + 1) % 7;
				const nextBin = nextDay * 24 + hourBin;
				if (!loadedBins.length || loadedBins[nextBin]) {
					binRendered = false;
					selectedDay = nextDay;
				}
			}, 500);
		} else {
			// Advance through 24 hour bins, gated on the previous bin being painted
			playInterval = setInterval(() => {
				if (!binRendered) return;
				const next = $selectedTimeBin >= 23 ? 0 : $selectedTimeBin + 1;
				if (!loadedBins.length || loadedBins[next]) {
					binRendered = false;
					selectedTimeBin.set(next);
				}
			}, 150);
		}
	}

	function stopPlay() {
		playing = false;
		if (playInterval) {
			clearInterval(playInterval);
			playInterval = null;
		}
	}

	// ── Cache progress tracking ───────────────────────────────────────────────
	let loadedBins: boolean[] = [];
	let loadedCount = 0;
	let progressCanvas: HTMLCanvasElement | null = null;
	let rafId: number | null = null;

	function onBinLoaded(bin: number) {
		if (loadedBins[bin]) return;
		loadedBins[bin] = true;
		if (!rafId) {
			rafId = requestAnimationFrame(() => {
				rafId = null;
				redrawProgress();
			});
		}
	}

	function resetLoadedBins(total: number) {
		loadedBins = new Array(total).fill(false);
		loadedCount = 0;
		redrawProgress();
	}

	function redrawProgress() {
		if (!progressCanvas) return;
		const ctx = progressCanvas.getContext('2d');
		if (!ctx) return;
		const w = progressCanvas.width,
			h = progressCanvas.height;
		ctx.fillStyle = '#2e2e2e';
		ctx.fillRect(0, 0, w, h);

		if ($collapseMode === 'none' && loadedBins.length === 168) {
			// 7 day segments — filled if the current hour is cached for that day
			loadedCount = 0;
			for (let d = 0; d < 7; d++) {
				const cached = loadedBins[d * 24 + hourBin];
				if (cached) loadedCount++;
				const x1 = Math.floor((d / 7) * w);
				const x2 = Math.floor(((d + 1) / 7) * w) - 1;
				ctx.fillStyle = d === selectedDay ? '#5a9ef0' : cached ? '#3a6ea8' : '#2e2e2e';
				if (cached || d === selectedDay) ctx.fillRect(x1, 0, Math.max(1, x2 - x1), h);
			}
		} else {
			const total = loadedBins.length;
			loadedCount = loadedBins.reduce((s, v) => s + (v ? 1 : 0), 0);
			if (total === 0) return;
			ctx.fillStyle = '#3a6ea8';
			for (let i = 0; i < total; i++) {
				if (!loadedBins[i]) continue;
				const x1 = Math.floor((i / total) * w);
				const x2 = Math.floor(((i + 1) / total) * w);
				ctx.fillRect(x1, 0, Math.max(1, x2 - x1), h);
			}
		}
	}

	// Redraw whenever bins, day selection, or hour changes
	$: if (browser && progressCanvas) {
		// Touch reactive deps so Svelte re-runs this block when any of them change.
		// eslint-disable-next-line @typescript-eslint/no-unused-expressions
		($collapseMode, selectedDay, hourBin, loadedBins);
		redrawProgress();
	}

	// ── Prefetch system ───────────────────────────────────────────────────────
	let prefetchingCount = 0;
	const prefetcher = browser
		? new PrefetchManager(
				(n) => {
					prefetchingCount = n;
				},
				(bin) => {
					onBinLoaded(bin);
				}
			)
		: null;

	let warmCollapseMode = '';
	let warmDirectionBin: number | null | undefined = undefined;

	function maybeRestartWarm(collapse: typeof $collapseMode, dir: number | null) {
		if (!prefetcher || !map) return;
		if (collapse === warmCollapseMode && dir === warmDirectionBin) return;
		warmCollapseMode = collapse;
		warmDirectionBin = dir;

		prefetcher.cancel();
		stopPlay();

		if (collapse === 'all') {
			resetLoadedBins(0);
			return;
		}

		// Warm EXACTLY the tiles deck requested (currentDeckTiles); on first mount
		// deck hasn't fetched yet — retry until its indices exist.
		const tiles = currentDeckTiles();
		if (tiles.length === 0) {
			warmCollapseMode = ''; // let the retry pass the change guard
			setTimeout(() => maybeRestartWarm(get(collapseMode), get(selectedDirectionBin)), 600);
			return;
		}

		const maxBin = collapse === 'day' ? 23 : 167;
		resetLoadedBins(maxBin + 1);
		const order = collapse === 'none' ? weekWarmOrder(hourBin) : undefined;
		prefetcher.startWarm(
			$selectedTimeBin,
			maxBin,
			tiles,
			collapse,
			dir,
			order,
			$speedFloor,
			$speedCeil,
			$accelThresh
		);
	}

	$: if (browser) maybeRestartWarm($collapseMode, $selectedDirectionBin);

	function prefetchTimeBins(bin: number, mode: 'none' | 'day') {
		if (!prefetcher || !map) return;
		prefetcher.schedule(200, (signal) => {
			if (!map) return;
			const tiles = currentDeckTiles();
			const maxBin = mode === 'day' ? 23 : 167;
			const wrap = (b: number) => ((b % (maxBin + 1)) + maxBin + 1) % (maxBin + 1);
			for (const d of [-4, -3, -2, -1, 1, 2, 3, 4]) {
				const b = wrap(bin + d);
				prefetcher.fetch(
					buildTileUrls(
						[b],
						tiles,
						mode,
						$selectedDirectionBin,
						$speedFloor,
						$speedCeil,
						$accelThresh
					),
					signal,
					b
				);
			}
			const idleFn = () => {
				if (signal.aborted) return;
				for (const d of [-8, -7, -6, -5, 5, 6, 7, 8]) {
					const b = wrap(bin + d);
					prefetcher.fetch(
						buildTileUrls(
							[b],
							tiles,
							mode,
							$selectedDirectionBin,
							$speedFloor,
							$speedCeil,
							$accelThresh
						),
						signal,
						b
					);
				}
			};
			if ('requestIdleCallback' in window)
				(window as Window & { requestIdleCallback: (cb: () => void) => void }).requestIdleCallback(
					idleFn
				);
			else idleFn();
		});
	}

	function prefetchDirs(dir: number | null) {
		if (!prefetcher || !map || dir === null) return;
		prefetcher.schedule(200, (signal) => {
			if (!map) return;
			const tiles = currentDeckTiles();
			const adjacent = [(dir + 10) % 12, (dir + 11) % 12, (dir + 1) % 12, (dir + 2) % 12];
			const urls = adjacent.flatMap((d) =>
				buildTileUrls(
					[$selectedTimeBin],
					tiles,
					$collapseMode,
					d,
					$speedFloor,
					$speedCeil,
					$accelThresh
				)
			);
			prefetcher.fetch(urls, signal);
		});
	}

	let viewportWarmTimer: ReturnType<typeof setTimeout> | null = null;

	function prefetchViewport() {
		if (!prefetcher || !map || $collapseMode === 'all') return;
		// Deck fetches (and caches) the new viewport's current-bin tiles itself via
		// getTileData; only the OTHER bins need re-warming after the move settles.
		if (viewportWarmTimer) clearTimeout(viewportWarmTimer);
		viewportWarmTimer = setTimeout(() => {
			viewportWarmTimer = null;
			// Re-read the live store: it may have changed during the 400ms timer.
			const collapseNow = get(collapseMode);
			if (!map || !prefetcher || collapseNow === 'all') return;
			// Force a restart for the new viewport's deck tiles (incl. the retry path
			// while deck is still fetching them).
			warmCollapseMode = '';
			maybeRestartWarm(collapseNow, get(selectedDirectionBin));
		}, 400);
	}

	$: if (browser && $collapseMode !== 'all')
		prefetchTimeBins($selectedTimeBin, $collapseMode as 'none' | 'day');
	$: if (browser) prefetchDirs($selectedDirectionBin);

	// ── Map setup ────────────────────────────────────────────────────────────
	// Use the shared viewStateStore (populated by the map page) as the default,
	// so navigating here keeps the same viewport. Fall back to user prefs or world view.
	const storedView = browser ? get(viewStateStore) : null;
	const defaultView = {
		longitude: storedView?.longitude || data.mapDefaults.longitude,
		latitude: storedView?.latitude || data.mapDefaults.latitude,
		zoom: storedView?.zoom || data.mapDefaults.zoom,
		pitch: 0,
		bearing: 0
	};

	let initialViewState = browser ? getInitialViewState(defaultView) : defaultView;
	$viewStateStore = initialViewState;

	let map: maplibregl.Map | null = null;
	let viewportManager: ViewportManager | null = null;

	// ── Cell inspector ───────────────────────────────────────────────────────
	// Hover shows a live card (desktop only — touch never hovers); click/tap
	// PINS a second card so pinned-vs-hover comparison works. Scalars ride the
	// picked tile datum for free; the windrose (12 direction bins) is fetched
	// per cell — all-time, only stored at r10/r12 (zoom ≥ 10).
	let hoverCell: CellScalars | null = null;
	let pinnedCell: CellScalars | null = null;
	let hoverDir: DirBin[] | 'loading' | 'unavailable' | null = null;
	let pinnedDir: DirBin[] | 'loading' | 'unavailable' | null = null;
	let hoverDirTimer: ReturnType<typeof setTimeout> | null = null;

	const dirCache = new Map<string, DirBin[]>();

	async function fetchDirBins(h3Index: string, res: 10 | 12): Promise<DirBin[]> {
		try {
			const r = await fetch(`/api/h3-cell-dir?h3=${h3Index}&resolution=${res}`);
			if (!r.ok) return [];
			const bins = (await r.json()) as DirBin[];
			if (dirCache.size > 300) dirCache.clear();
			dirCache.set(h3Index, bins);
			return bins;
		} catch {
			return []; // errors show "no direction data", uncached so a retry can heal
		}
	}

	// debounceMs > 0 = hover path: don't fetch until the cursor rests on the cell.
	function resolveDir(
		h3Index: string,
		apply: (v: DirBin[] | 'loading' | 'unavailable') => void,
		stillCurrent: () => boolean,
		debounceMs = 0
	) {
		const res = dirResolution(h3Index);
		if (res === null) return apply('unavailable');
		const cached = dirCache.get(h3Index);
		if (cached) return apply(cached);
		apply('loading');
		const run = () => fetchDirBins(h3Index, res).then((b) => stillCurrent() && apply(b));
		if (debounceMs > 0) hoverDirTimer = setTimeout(run, debounceMs);
		else run();
	}

	function onCellHover(e: CustomEvent<{ info: { object?: CellScalars } }>) {
		const obj = e.detail.info?.object;
		if (obj && typeof obj.h3_index === 'string') {
			if (hoverCell?.h3_index === obj.h3_index) return;
			if (hoverDirTimer) clearTimeout(hoverDirTimer);
			hoverCell = obj;
			const h3Index = obj.h3_index;
			resolveDir(
				h3Index,
				(v) => (hoverDir = v),
				() => hoverCell?.h3_index === h3Index,
				250
			);
		} else if (hoverCell !== null) {
			if (hoverDirTimer) clearTimeout(hoverDirTimer);
			hoverCell = null;
			hoverDir = null;
		}
	}

	function onCellClick(e: CustomEvent<{ feature: CellScalars }>) {
		const obj = e.detail.feature;
		if (!obj || typeof obj.h3_index !== 'string') return;
		if (pinnedCell?.h3_index === obj.h3_index) return unpinCell(); // tap again = unpin
		pinnedCell = obj;
		const h3Index = obj.h3_index;
		resolveDir(
			h3Index,
			(v) => (pinnedDir = v),
			() => pinnedCell?.h3_index === h3Index
		);
	}

	function unpinCell() {
		pinnedCell = null;
		pinnedDir = null;
	}

	// Stop play when switching modes
	$: if ($collapseMode) stopPlay();

	$: h3CellsTileUrl = (() => {
		let u = `/api/h3-cells/{z}/{x}/{y}?time_bin=${$selectedTimeBin}`;
		if ($collapseMode !== 'none') u += `&collapse=${$collapseMode}`;
		if ($selectedDirectionBin !== null) u += `&direction_bin=${$selectedDirectionBin}`;
		if ($speedFloor > 0 || $speedCeil < 200)
			u += `&speed_floor=${$speedFloor}&speed_ceil=${$speedCeil}`;
		if ($accelThresh !== 2.5) u += `&accel_thresh=${$accelThresh}`;
		return u;
	})();

	$: deckLayerConfigs = [
		h3CellsTileUrl
			? {
					id: 'h3-heatmap',
					type: 'TiledH3HexagonLayer',
					visible: true,
					props: {
						data: h3CellsTileUrl,
						onViewportLoad,
						getFillColor: (d: CellScalars) => {
							let t: number;
							if ($colorMode === 'density') {
								// n = pruned bead count
								t = Math.min((d.n ?? 0) / 1000, 1);
							} else if ($colorMode === 'spread') {
								t = Math.min(((d.p90 ?? 0) - (d.p50 ?? 0)) / 60, 1);
							} else if ($colorMode === 'brake' || $colorMode === 'accel') {
								// Symmetric hard-event time shares from the signed accel tdigest:
								// brake = share below -2.5 m/s², accel = share above +2.5. Measured to
								// balance (medians 0.48%/0.38%, p99 3.1%/2.4%) → one common 3% cap, and a
								// sqrt ramp because the signal is a sparse tail (~80% of cells zero).
								const share = $colorMode === 'brake' ? (d.brake_share ?? 0) : (d.accel_share ?? 0);
								t = Math.sqrt(Math.min(share / 0.03, 1));
							} else {
								t = Math.min((d.p50 ?? 0) / 200, 1);
							}
							return turboColor(t);
						},
						extruded: $extruded,
						// height = sqrt(occupancy seconds): keeps ordering but compresses the top so
						// dwell cells (parking, 10^6 s) don't spike to space. Floor of 2:
						// near-zero extrusions z-fight the interleaved basemap and vanish (a
						// single 2s pass has occ<1s — those cells rendered as holes in the trail).
						getElevation: (d: CellScalars) => Math.max(2, Math.sqrt(d.occ ?? 0)),
						elevationScale: $extruded ? 3 : 0,
						opacity: 0.7,
						pickable: true,
						autoHighlight: true,
						highlightColor: [255, 255, 255, 80]
					},
					updateTriggers: {
						getFillColor: [$colorMode],
						extruded: [$extruded],
						elevationScale: [$extruded]
					}
				}
			: null
	].filter(Boolean);

	function setupMap(m: maplibregl.Map): () => void {
		map = m;
		viewportManager = new ViewportManager(m, initialViewState);

		m.on('load', () => {
			setTimeout(() => m.resize(), 100);
			// h3 mode: the hex layer (especially 3D extrusion) fights the basemap's OSM
			// building extrusions at near zoom — drop them here. building-3d is minzoom 14,
			// so this only affects near zoom. Scoped to this page; the main map keeps them.
			if (m.getLayer('building-3d')) m.setLayoutProperty('building-3d', 'visibility', 'none');
			if (prefetcher && $collapseMode !== 'all') {
				// maybeRestartWarm retries until deck's first tiles are recorded.
				warmCollapseMode = '';
				maybeRestartWarm($collapseMode, $selectedDirectionBin);
			}
			if (progressCanvas) {
				progressCanvas.width = progressCanvas.offsetWidth || 208;
				redrawProgress();
			}
		});
		m.on('moveend', prefetchViewport);
		m.on('zoomend', prefetchViewport);

		return () => {
			viewportManager?.destroy();
			viewportManager = null;
			map = null;
		};
	}

	beforeNavigate(() => {
		flushViewStateToUrl(get(viewStateStore));
	});

	onDestroy(() => {
		stopPlay();
		if (rafId) cancelAnimationFrame(rafId);
		if (viewportWarmTimer) clearTimeout(viewportWarmTimer);
		if (hoverDirTimer) clearTimeout(hoverDirTimer);
		prefetcher?.cancel();
	});

	const legendMin = '0';
	$: legendMax =
		$colorMode === 'density'
			? '1000+'
			: $colorMode === 'spread'
				? '60+ km/h range'
				: $colorMode === 'brake'
					? `3%+ time < −${$accelThresh} m/s²`
					: $colorMode === 'accel'
						? `3%+ time > +${$accelThresh} m/s²`
						: '200+ km/h';
</script>

<svelte:head>
	<title>KalaMaps - Statistics · Traffic map</title>
</svelte:head>

<MapShell {initialViewState} onmapready={setupMap}>
	{#snippet overlay(m)}
		{#if m}
			<DeckGLOverlay
				map={m}
				layerConfigs={deckLayerConfigs}
				on:hover={onCellHover}
				on:featureClick={onCellClick}
			/>
		{/if}
		<div class="inspector-stack">
			{#if pinnedCell}
				<CellInspectorCard
					title="Pinned"
					pinned
					scalars={pinnedCell}
					dirBins={pinnedDir}
					on:close={unpinCell}
				/>
			{/if}
			{#if hoverCell && hoverCell.h3_index !== pinnedCell?.h3_index}
				<CellInspectorCard title="Hover" scalars={hoverCell} dirBins={hoverDir} />
			{/if}
		</div>
	{/snippet}

	<SidebarLayout {panelOpen} scrollablePanel>
		{#snippet header()}
			<TopBar
				leftIcon="bar_chart"
				leftTitle="Statistics tools"
				rightIcon="tune"
				rightTitle="Thresholds"
				on:toggleDevices={toggleStats}
				on:toggleDates={toggleThresholds}
			/>
			{#if prefetchingCount > 0}
				<span class="prefetch-dot" title="{prefetchingCount} tiles loading"></span>
			{/if}
		{/snippet}

		{#snippet panel()}
			{#if thresholdsOpen}
				<div class="placeholder-pane">
					<span class="material-icons" style="font-size:40px;color:#444">tune</span>
					<p>Threshold settings coming soon</p>
				</div>
			{:else}
				<!-- speed band: height counts only time spent moving inside [floor, ceil] km/h -->
				<div class="control-section">
					<div class="floor-row">
						<span class="section-label">Speed ≥</span>
						<input
							type="range"
							min="0"
							max="200"
							step="1"
							bind:value={floorInput}
							on:change={() => {
								if (floorInput > ceilInput) ceilInput = floorInput;
								speedFloor.set(floorInput);
								speedCeil.set(ceilInput);
							}}
							title="Occupancy height counts only time spent moving faster than this. 0 = include standing, 2 = moving-only."
						/>
						<span class="value-label">{floorInput === 0 ? 'all' : `${floorInput} km/h`}</span>
					</div>
					<div class="floor-row">
						<span class="section-label">Speed ≤</span>
						<input
							type="range"
							min="0"
							max="200"
							step="1"
							bind:value={ceilInput}
							on:change={() => {
								if (ceilInput < floorInput) floorInput = ceilInput;
								speedFloor.set(floorInput);
								speedCeil.set(ceilInput);
							}}
							title="Occupancy height counts only time spent moving slower than this. 200 = open-ended."
						/>
						<span class="value-label">{ceilInput >= 200 ? 'max' : `${ceilInput} km/h`}</span>
					</div>
				</div>

				<!-- Collapse mode. Week (exact hour-of-week) exists only in heavy ingest
				     mode — light mode has no day-of-week dimension and the API would
				     silently serve the same hour-of-day data for all 7 days. -->
				<div class="control-section">
					<div class="btn-group">
						{#if data.h3Mode === 'heavy'}
							<button
								class="btn"
								class:active={$collapseMode === 'none'}
								on:click={() => collapseMode.set('none')}
								title="Hour of day per day of week">Week</button
							>
						{/if}
						<button
							class="btn"
							class:active={$collapseMode === 'day'}
							on:click={() => collapseMode.set('day')}
							title="Average across all days per hour">24h avg</button
						>
						<button
							class="btn"
							class:active={$collapseMode === 'all'}
							on:click={() => collapseMode.set('all')}
							title="All time — total aggregate">All</button
						>
					</div>
				</div>

				<!-- Time controls (hidden in 'all' mode) -->
				{#if $collapseMode !== 'all'}
					<div class="control-section">
						<!-- Row: label + play button -->
						<div class="time-row">
							<span class="section-label">
								{#if $collapseMode === 'none'}
									<span class="value-label">{DAYS[selectedDay]}</span>
									<span style="color:#aaa"> · </span>
									<span class="value-label">{String(hourBin).padStart(2, '0')}:00</span>
								{:else}
									<span class="value-label">{String($selectedTimeBin).padStart(2, '0')}:00</span>
									<span style="color:#777; font-size:0.85em"> avg</span>
								{/if}
							</span>
							<button
								class="play-btn"
								class:playing
								on:click={togglePlay}
								title={playing ? 'Pause' : 'Play'}
							>
								{#if playing}⏸{:else}▶{/if}
							</button>
						</div>

						<!-- Week mode: day slider -->
						{#if $collapseMode === 'none'}
							<div class="slider-wrap" style="margin-bottom:4px">
								<canvas
									width={208}
									height={14}
									class="track-canvas day-track-canvas"
									style="opacity:0"
								></canvas>
								<input type="range" min="0" max="6" bind:value={selectedDay} class="track-input" />
							</div>
							<div class="day-tick-row">
								{#each DAYS as _d, i (i)}
									<span class="day-tick" class:active={selectedDay === i}>{DAY_KEYS[i]}</span>
								{/each}
							</div>
						{/if}

						<!-- Hour slider with cache progress canvas underneath -->
						<div class="slider-wrap">
							<canvas bind:this={progressCanvas} width={208} height={14} class="track-canvas"
							></canvas>
							{#if $collapseMode === 'none'}
								<input type="range" min="0" max="23" bind:value={hourBin} class="track-input" />
							{:else}
								<input
									type="range"
									min="0"
									max="23"
									bind:value={$selectedTimeBin}
									class="track-input"
								/>
							{/if}
						</div>
						<div class="cache-label">
							{#if $collapseMode === 'none'}
								{loadedCount} / 7 days cached at {String(hourBin).padStart(2, '0')}:00
							{:else}
								{loadedCount} / 24 bins cached
							{/if}
						</div>
					</div>
				{/if}

				<!-- Color mode -->
				<div class="control-section">
					<div class="section-label">Color</div>
					<div class="btn-group">
						<button
							class="btn"
							class:active={$colorMode === 'speed'}
							on:click={() => colorMode.set('speed')}>Speed P50</button
						>
						<button
							class="btn"
							class:active={$colorMode === 'spread'}
							on:click={() => colorMode.set('spread')}
							title="P90−P50: speed inconsistency">Spread</button
						>
						<button
							class="btn"
							class:active={$colorMode === 'density'}
							on:click={() => colorMode.set('density')}>Density</button
						>
						<button
							class="btn"
							class:active={$colorMode === 'brake'}
							on:click={() => colorMode.set('brake')}
							title="Share of driving time decelerating harder than 2.5 m/s² — junction/roundabout detector"
							>Braking</button
						>
						<button
							class="btn"
							class:active={$colorMode === 'accel'}
							on:click={() => colorMode.set('accel')}
							title="Share of driving time accelerating harder than the threshold — the symmetric twin of Braking"
							>Accel</button
						>
					</div>
					{#if $colorMode === 'brake' || $colorMode === 'accel'}
						<div class="floor-row">
							<span class="section-label">|a| ≥</span>
							<input
								type="range"
								min="0.5"
								max="10"
								step="0.5"
								bind:value={threshInput}
								on:change={() => accelThresh.set(threshInput)}
								title="Severity threshold (m/s²) for both modes. 2.5 ≈ firm, 5 ≈ hard, 8+ ≈ emergency stop."
							/>
							<span class="value-label">{threshInput} m/s²</span>
						</div>
					{/if}
				</div>

				<!-- Extrusion -->
				<label class="control-row">
					<input type="checkbox" bind:checked={$extruded} />
					<span>3D extrusion</span>
				</label>

				<!-- Legend -->
				<div class="control-section">
					<div class="legend">
						<div
							class="legend-bar"
							style="background: linear-gradient(to right,
		              rgb(48,18,59), rgb(49,151,223), rgb(89,231,121),
		              rgb(248,197,38), rgb(237,60,15), rgb(122,4,3))"
						></div>
						<div class="legend-labels">
							<span>{legendMin}</span>
							<span>{legendMax}</span>
						</div>
					</div>
				</div>
			{/if}
		{/snippet}

		{#snippet bottom()}
			<BottomMenu />
			{#if menuOpen}
				<StatsMenuSheet current={TOOL.href} on:close={() => (menuOpen = false)} />
			{/if}
		{/snippet}
	</SidebarLayout>
</MapShell>

<style>
	.prefetch-dot {
		position: absolute;
		top: 8px;
		right: 8px;
		display: inline-block;
		width: 7px;
		height: 7px;
		border-radius: 50%;
		background: #4a90e2;
		flex-shrink: 0;
		animation: pulse 1s ease-in-out infinite;
	}
	@keyframes pulse {
		0%,
		100% {
			opacity: 1;
		}
		50% {
			opacity: 0.25;
		}
	}

	.placeholder-pane {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 12px;
		height: 100%;
		color: #555;
		font-size: 13px;
		padding: 32px 16px;
		text-align: center;
	}

	/* ── Controls ── */
	.control-row {
		display: flex;
		align-items: center;
		gap: 8px;
		margin-bottom: 8px;
		cursor: pointer;
	}
	.control-row input[type='checkbox'] {
		accent-color: #4a90e2;
	}

	.control-section {
		margin-bottom: 10px;
	}

	.section-label {
		font-size: 0.85em;
		color: #aaa;
		margin-bottom: 4px;
		display: block;
	}
	.value-label {
		color: #eee;
		font-weight: 600;
	}

	.time-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		margin-bottom: 5px;
	}
	.time-row .section-label {
		margin-bottom: 0;
	}

	.floor-row {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.floor-row .section-label {
		margin-bottom: 0;
		white-space: nowrap;
	}
	.floor-row input[type='range'] {
		flex: 1;
		min-width: 0;
	}
	.floor-row .value-label {
		min-width: 52px;
		text-align: right;
		font-size: 0.85em;
	}

	/* Play button */
	.play-btn {
		background: #333;
		border: 1px solid #555;
		border-radius: 4px;
		color: #ccc;
		cursor: pointer;
		font-size: 11px;
		padding: 2px 7px;
		line-height: 1.4;
		transition: background 0.15s;
		flex-shrink: 0;
	}
	.play-btn:hover {
		background: #444;
	}
	.play-btn.playing {
		background: #4a90e2;
		color: #fff;
		border-color: #4a90e2;
	}

	/* Combined slider + cache progress bar */
	.slider-wrap {
		position: relative;
		height: 22px;
		display: flex;
		align-items: center;
	}

	.track-canvas {
		position: absolute;
		left: 0;
		top: 50%;
		transform: translateY(-50%);
		width: 100%;
		height: 14px;
		border-radius: 4px;
		pointer-events: none;
	}

	.track-input {
		position: relative;
		width: 100%;
		z-index: 1;
		-webkit-appearance: none;
		appearance: none;
		background: transparent;
		height: 22px;
		margin: 0;
		cursor: pointer;
	}
	.track-input::-webkit-slider-runnable-track {
		background: transparent;
		height: 14px;
	}
	.track-input::-moz-range-track {
		background: transparent;
		height: 14px;
		border: none;
	}
	.track-input::-webkit-slider-thumb {
		-webkit-appearance: none;
		width: 16px;
		height: 16px;
		border-radius: 50%;
		background: #ffffff;
		box-shadow: 0 1px 4px rgba(0, 0, 0, 0.6);
		cursor: pointer;
		margin-top: -1px;
	}
	.track-input::-moz-range-thumb {
		width: 16px;
		height: 16px;
		border-radius: 50%;
		background: #ffffff;
		box-shadow: 0 1px 4px rgba(0, 0, 0, 0.6);
		cursor: pointer;
		border: none;
	}

	.cache-label {
		font-size: 10px;
		color: #555;
		text-align: right;
		margin-top: 2px;
	}

	/* ── Day-of-week tick labels (under day slider) ── */
	.day-tick-row {
		display: flex;
		justify-content: space-between;
		margin-bottom: 6px;
		padding: 0 2px;
	}
	.day-tick {
		font-size: 11px;
		font-weight: 600;
		color: #666;
		flex: 1;
		text-align: center;
		transition: color 0.15s;
	}
	.day-tick.active {
		color: #4a90e2;
	}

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
	.btn:hover:not(.active) {
		background: #333;
	}

	.legend {
		margin-top: 4px;
	}
	.legend-bar {
		height: 10px;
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

	/* Cell-inspector cards: top-right column, clear of the native zoom stack
	   (right offset desktop; below the nudged nav on mobile). The stack itself
	   is click-through; the cards re-enable pointer events. */
	.inspector-stack {
		position: absolute;
		top: 8px;
		right: 52px;
		z-index: 1100;
		display: flex;
		flex-direction: column;
		gap: 8px;
		pointer-events: none;
	}
	@media (max-width: 1023px) {
		.inspector-stack {
			top: 64px;
			right: 8px;
		}
	}
</style>
