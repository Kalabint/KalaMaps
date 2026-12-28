<!--
  The ways of a period over a quiet map: brighter and wider the more often they
  were driven (countWays). One finger scrolls the page, two move the map; "All"
  and a new period refit the camera, a theme change redraws.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { get } from 'svelte/store';
	import 'maplibre-gl/dist/maplibre-gl.css';
	// Static on purpose: preloaded beside the page's code. An import() on mount lands
	// while the figures are read and drawn, and holds them up.
	import maplibregl from 'maplibre-gl';
	import { FULL_CREDIT, quietMapStyle } from '$lib/picture/basemap';
	import { DATA_CREDIT } from '$lib/publicConfig';
	import { WEB_TOKENS } from '$lib/picture/draw';
	import { LEVELS, cellFor, countWays, type Bounds, type Way } from '$lib/picture/reviewTrack';
	import { cssColour, mapDark } from '$lib/theme';

	let {
		ways,
		bounds,
		padding
	}: {
		ways: readonly Way[];
		bounds: Bounds | null;
		/** What the page lays over the map at its head and foot, px. */
		padding: { top: number; bottom: number };
	} = $props();

	const WIDTHS = [2.2, 2.6, 3.2, 4];

	let el: HTMLDivElement | undefined = $state();
	let map = $state.raw<maplibregl.Map | null>(null);
	/** Counts up when a style has its line layers: the data is set again. */
	let drawn = $state(0);
	let failed = $state(false);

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

	const levels = $derived(bounds ? countWays(ways, cellFor(bounds)) : []);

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

	/** The camera moves when what to show changes, never against a gesture in between. */
	const fitKey = $derived(JSON.stringify([bounds, padding]));
	$effect(() => {
		const [b, pad] = JSON.parse(fitKey) as [Bounds | null, { top: number; bottom: number }];
		if (!map || !b) return;
		// eslint-disable-next-line no-restricted-syntax -- standalone card map, no ViewportManager or followed camera
		map.fitBounds(b, {
			padding: { top: pad.top + 16, bottom: pad.bottom + 16, left: 28, right: 28 },
			maxZoom: 15,
			duration: 0
		});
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
