<!--
  The ways of a period over a quiet map: brighter and wider the more often they
  were driven (countWays), counted anew in a worker for the zoom the map is at.
  One finger scrolls the page, two move the map; new bounds and a new size refit
  the camera, a theme change redraws.
-->
<script lang="ts">
	import { onDestroy, onMount, untrack } from 'svelte';
	import { get } from 'svelte/store';
	import 'maplibre-gl/dist/maplibre-gl.css';
	// Static on purpose: preloaded beside the page's code. An import() on mount lands
	// while the figures are read and drawn, and holds them up.
	import * as maplibregl from 'maplibre-gl';
	import '$lib/utils/mapWorker';
	import { FULL_CREDIT, quietMapStyle } from '$lib/picture/basemap';
	import { DATA_CREDIT } from '$lib/publicConfig';
	import { WEB_TOKENS } from '$lib/picture/draw';
	import { LEVELS, cellAtZoom, countWays, type Bounds, type Way } from '$lib/picture/reviewTrack';
	import type { CountRequest, CountResult } from '$lib/picture/countWays.worker';
	import { cssColour, mapDark } from '$lib/theme';

	let {
		ways,
		bounds,
		padding,
		of,
		dim,
		tier,
		finer
	}: {
		ways: readonly Way[];
		bounds: Bounds | null;
		/** What the page lays over the map at its head and foot, px. */
		padding: { top: number; bottom: number };
		/** Whose ways these are: the first fit of each is at once. */
		of: string | null;
		/** The ways are those of the period before the one asked for. */
		dim: boolean;
		/** The tier the ways were taken from. */
		tier: number;
		/** The ways within [w, s, e, n] from `tier`; null where they cannot be read. */
		finer: (view: number[], tier: number, signal: AbortSignal) => Promise<Way[] | null>;
	} = $props();

	const WIDTHS = [2.2, 2.6, 3.2, 4];
	const GLIDE_MS = 350;

	let el: HTMLDivElement | undefined = $state();
	let map = $state.raw<maplibregl.Map | null>(null);
	/** Counts up when a style has its line layers: the data is set again. */
	let drawn = $state(0);
	let failed = $state(false);
	/** The grid of the zoom the map has settled at. */
	let cell = $state<number | null>(null);
	/** The lines on the map: the former ones stay until the new count is there. */
	let levels = $state.raw<Way[][]>([]);

	/** The finest tier there is to ask for. */
	const FINEST_TIER = 6;
	/** A finer part of the ways, for the view the map is zoomed in on. */
	let detail = $state.raw<{ of: readonly Way[]; box: number[]; tier: number; ways: Way[] } | null>(
		null
	);
	let asking: AbortController | undefined;

	function settle(m: maplibregl.Map) {
		const grid = cellAtZoom(m.getZoom(), m.getCenter().lat);
		cell = grid;
		refine(m, Math.max(FINEST_TIER, Math.floor(Math.log2(grid)) + 1));
	}

	/** Asks for finer ways where the grid is finer than the points the ways have. */
	function refine(m: maplibregl.Map, wanted: number) {
		asking?.abort();
		if (wanted >= tier) return void (detail = null);
		const b = m.getBounds();
		const [w, s, e, n] = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
		const holds =
			detail?.of === ways &&
			w >= detail.box[0] &&
			s >= detail.box[1] &&
			e <= detail.box[2] &&
			n <= detail.box[3];
		if (holds && detail!.tier <= wanted) return;
		// Outside the part held, all of the ways stand in until the next one is there.
		if (!holds) detail = null;
		// Half the view around it, for a small move.
		const [x, y] = [(e - w) / 2, (n - s) / 2];
		const box = [w - x, s - y, e + x, n + y];
		const of_ = ways;
		asking = new AbortController();
		const { signal } = asking;
		void finer(box, wanted, signal).then((found) => {
			if (found && !signal.aborted) detail = { of: of_, box, tier: wanted, ways: found };
		});
	}

	const ground = () => (get(mapDark) ? 'night' : 'day');

	function addLines(m: maplibregl.Map) {
		const g = ground();
		m.addSource('ways', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
		const layer = (id: string, level: number, colour: string, width: number) =>
			m.addLayer({
				id,
				type: 'line',
				source: 'ways',
				filter: ['==', ['get', 'level'], level],
				layout: { 'line-cap': 'round', 'line-join': 'round' },
				paint: { 'line-color': colour, 'line-width': width }
			});
		// All casings first, so one level's casing does not cut another's line.
		for (let i = 0; i < LEVELS; i++)
			layer(`rim-${i}`, i, cssColour(`--km-pic-${g}-ground`), WIDTHS[i] + 2.5);
		for (let i = 0; i < LEVELS; i++) layer(`way-${i}`, i, cssColour(WEB_TOKENS[g][i]), WIDTHS[i]);
		drawn++;
	}

	async function restyle(m: maplibregl.Map, signal: AbortSignal) {
		const style = await quietMapStyle(ground(), true, signal);
		m.setStyle(style, { diff: false });
		m.once('style.load', () => addLines(m));
	}

	onMount(() => {
		const ctl = new AbortController();
		let made: maplibregl.Map | undefined;
		let unsubscribe: (() => void) | undefined;
		void (async () => {
			try {
				const style = await quietMapStyle(ground(), true, ctl.signal);
				if (ctl.signal.aborted) return;
				made = new maplibregl.Map({
					container: el!,
					style,
					center: [8.2, 46.8],
					zoom: 6,
					attributionControl: false,
					cooperativeGestures: true,
					dragRotate: false,
					pitchWithRotate: false
				});
				const m = made;
				m.once('load', () => {
					addLines(m);
					m.on('moveend', () => settle(m));
					map = m;
					let first = true;
					unsubscribe = mapDark.subscribe(() => {
						if (!first) void restyle(m, ctl.signal);
						first = false;
					});
				});
			} catch {
				// No WebGL or no style: the figures stand on their own.
				if (!ctl.signal.aborted) failed = true;
			}
		})();
		return () => {
			ctl.abort();
			unsubscribe?.();
			made?.remove();
		};
	});

	/** Without workers (tests) the count runs here. */
	const counter =
		typeof Worker === 'undefined'
			? null
			: new Worker(new URL('../../picture/countWays.worker.ts', import.meta.url), {
					type: 'module'
				});
	/** The ways the counter holds, and the number of the count asked last. */
	let held: readonly Way[] | null = null;
	let asked = 0;
	if (counter)
		counter.onmessage = ({ data }: MessageEvent<CountResult>) => {
			if (data.id === asked) levels = data.levels;
		};
	onDestroy(() => {
		counter?.terminate();
		asking?.abort();
	});

	$effect(() => {
		const [of_, grid] = [detail?.of === ways ? detail.ways : ways, cell];
		const id = ++asked;
		if (!of_.length) levels = [];
		else if (grid === null) return;
		else if (!counter) levels = countWays(of_, grid);
		else {
			const request: CountRequest = { id, cell: grid, ways: held === of_ ? undefined : of_ };
			held = of_;
			counter.postMessage(request);
		}
	});

	$effect(() => {
		void drawn;
		const source = map?.getSource('ways') as maplibregl.GeoJSONSource | undefined;
		source?.setData({
			type: 'FeatureCollection',
			features: levels.map((lines, level) => ({
				type: 'Feature',
				properties: { level },
				geometry: { type: 'MultiLineString', coordinates: lines }
			}))
		});
	});

	$effect(() => {
		void drawn;
		const opacity = dim ? 0.35 : 1;
		for (let i = 0; i < LEVELS; i++)
			for (const id of [`rim-${i}`, `way-${i}`])
				if (map?.getLayer(id)) map.setPaintProperty(id, 'line-opacity', opacity);
	});

	function fit(m: maplibregl.Map, b: Bounds, duration: number) {
		// eslint-disable-next-line no-restricted-syntax -- standalone card map, no ViewportManager or followed camera
		m.fitBounds(b, {
			padding: { top: padding.top + 16, bottom: padding.bottom + 16, left: 28, right: 28 },
			maxZoom: 15,
			duration
		});
	}

	/** The camera moves when what to show or the map's size changes, never against a gesture in between. */
	const fitKey = $derived(JSON.stringify(bounds));
	let fittedFor: string | null = null;
	$effect(() => {
		const b = JSON.parse(fitKey) as Bounds | null;
		const m = map;
		if (!m || !b) return;
		untrack(() => {
			const still = fittedFor !== of || matchMedia('(prefers-reduced-motion: reduce)').matches;
			fittedFor = of;
			fit(m, b, still ? 0 : GLIDE_MS);
			// A glide counts when it ends.
			if (still) settle(m);
		});
	});
	$effect(() => {
		const m = map;
		if (!m) return;
		// The padding is read at that moment; alone it does not move the camera.
		const refit = () => {
			if (bounds) fit(m, bounds, 0);
		};
		m.on('resize', refit);
		return () => void m.off('resize', refit);
	});
</script>

<div class="rm">
	<div class="canvas" bind:this={el}></div>
	{#if failed}<p>No map available.</p>{/if}
	<span class="credit">{failed ? DATA_CREDIT : FULL_CREDIT}</span>
</div>

<style>
	.rm,
	.canvas {
		position: absolute;
		inset: 0;
	}
	/* MapLibre's own class sets position: relative. */
	.canvas:global(.maplibregl-map) {
		position: absolute;
	}
	p {
		position: absolute;
		top: 40%;
		width: 100%;
		text-align: center;
		color: var(--km-text-muted);
	}
	.credit {
		position: absolute;
		left: 6px;
		right: 6px;
		bottom: 3px;
		/* Above the page's shade over the foot, which hid it. */
		z-index: 3;
		font-size: 9px;
		line-height: 1.2;
		text-align: right;
		color: var(--km-text-muted);
		pointer-events: none;
	}
</style>
