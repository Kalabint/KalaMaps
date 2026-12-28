<!--
  A circle for each place, larger with more time there: the user's own filled,
  found ones outlined. The camera fits when the choice changes, never against a
  gesture, and goes to the place picked in the list.
-->
<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import 'maplibre-gl/dist/maplibre-gl.css';
	import type maplibregl from 'maplibre-gl';
	import { createKalaMap } from '$lib/utils/mapInit';

	export interface PlaceDot {
		key: string;
		lat: number;
		lon: number;
		named: boolean;
		/** Seconds there; null unknown. */
		totalS: number | null;
	}

	let {
		dots,
		picked,
		fitKey,
		onpick
	}: {
		dots: readonly PlaceDot[];
		picked: { key: string; lat: number; lon: number } | null;
		/** Another value: show all the places again. */
		fitKey: string;
		onpick: (key: string) => void;
	} = $props();

	let el: HTMLDivElement | undefined = $state();
	let map = $state.raw<maplibregl.Map | null>(null);
	let failed = $state(false);
	/** The user moved the map since the last change of fitKey's choice. */
	let held = false;
	let fitted = '';

	onMount(() => {
		const m = createKalaMap(el!, { longitude: 8.2, latitude: 46.8, zoom: 6 });
		if (!m) {
			failed = true;
			return;
		}
		m.on('movestart', (e) => {
			if ((e as { originalEvent?: Event }).originalEvent) held = true;
		});
		m.on('load', () => {
			m.addSource('places', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
			m.addLayer({
				id: 'places',
				type: 'circle',
				source: 'places',
				layout: { 'circle-sort-key': ['-', 0, ['get', 'r']] },
				paint: {
					'circle-radius': ['get', 'r'],
					// theme-lint: data colour (the places drawn on the base map)
					'circle-color': '#2563eb',
					'circle-opacity': ['case', ['get', 'named'], 0.75, 0.12],
					'circle-stroke-width': ['case', ['get', 'picked'], 4, 2],
					// theme-lint: data colour (the places drawn on the base map)
					'circle-stroke-color': ['case', ['get', 'picked'], '#f59e0b', '#2563eb']
				}
			});
			m.on('click', 'places', (e) => {
				const key = e.features?.[0]?.properties.key;
				if (typeof key === 'string') onpick(key);
			});
			m.resize();
			map = m;
		});
		const size = new ResizeObserver(() => m.resize());
		size.observe(el!);
		return () => {
			size.disconnect();
			map = null;
			m.remove();
		};
	});

	$effect(() => {
		const max = Math.max(1, ...dots.map((d) => d.totalS ?? 0));
		(map?.getSource('places') as maplibregl.GeoJSONSource | undefined)?.setData({
			type: 'FeatureCollection',
			features: dots.map((d) => ({
				type: 'Feature',
				properties: {
					key: d.key,
					named: d.named,
					picked: d.key === picked?.key,
					r: 5 + 13 * Math.sqrt((d.totalS ?? 0) / max)
				},
				geometry: { type: 'Point', coordinates: [d.lon, d.lat] }
			}))
		});
	});

	$effect(() => {
		const key = fitKey;
		if (!map || !dots.length) return;
		const choice = (k: string) => k.slice(0, k.lastIndexOf('|'));
		if (key === fitted) return;
		if (choice(key) !== choice(fitted)) held = false;
		fitted = key;
		if (held) return;
		const lons = dots.map((d) => d.lon);
		const lats = dots.map((d) => d.lat);
		// eslint-disable-next-line no-restricted-syntax -- the page's own map, no followed camera
		map.fitBounds(
			[
				[Math.min(...lons), Math.min(...lats)],
				[Math.max(...lons), Math.max(...lats)]
			],
			{ padding: 32, maxZoom: 15, duration: 0 }
		);
	});

	$effect(() => {
		const at = picked;
		if (!at) return;
		untrack(() => {
			// eslint-disable-next-line no-restricted-syntax -- a tap on the list asks for this spot
			map?.easeTo({ center: [at.lon, at.lat], zoom: Math.max(map.getZoom(), 15) });
		});
	});
</script>

<div class="po">
	<div class="canvas" bind:this={el}></div>
	{#if failed}<p>No map available.</p>{/if}
</div>

<style>
	.po {
		position: relative;
		width: 100%;
		height: 100%;
	}
	.canvas {
		position: absolute;
		inset: 0;
		background: var(--km-surface-deep);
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
</style>
