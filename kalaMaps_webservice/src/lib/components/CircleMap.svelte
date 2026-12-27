<!--
  A circle on a small map, for a place and for the Privacy circle: the whole of it
  in view, a tap reports where to move it.
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import 'maplibre-gl/dist/maplibre-gl.css';
	import type maplibregl from 'maplibre-gl';
	import { createKalaMap } from '$lib/utils/mapInit';

	let {
		at,
		radiusM,
		ontap
	}: {
		at: { lat: number; lon: number };
		radiusM: number;
		ontap: (at: { lat: number; lon: number }) => void;
	} = $props();

	/** The radius as a polygon: 64 points around the centre. */
	function circle(lat: number, lon: number, m: number): GeoJSON.Feature {
		const dLat = m / 111_195;
		const dLon = dLat / Math.max(0.01, Math.cos((lat * Math.PI) / 180));
		const ring = Array.from({ length: 65 }, (_, i) => {
			const a = (i / 64) * 2 * Math.PI;
			return [lon + dLon * Math.cos(a), lat + dLat * Math.sin(a)];
		});
		return {
			type: 'Feature',
			properties: {},
			geometry: { type: 'Polygon', coordinates: [ring] }
		};
	}
	const centre = (): GeoJSON.Feature => ({
		type: 'Feature',
		properties: {},
		geometry: { type: 'Point', coordinates: [at.lon, at.lat] }
	});

	let mapEl: HTMLDivElement | undefined = $state();
	let map: maplibregl.Map | null = null;
	let ready = $state(false);

	/** The whole circle in view, with room around it. */
	export function frame(): void {
		if (!map) return;
		const ring = (circle(at.lat, at.lon, radiusM).geometry as GeoJSON.Polygon).coordinates[0];
		const lons = ring.map((p) => p[0]);
		const lats = ring.map((p) => p[1]);
		// eslint-disable-next-line no-restricted-syntax -- a small map of its own, no followed camera
		map.fitBounds(
			[
				[Math.min(...lons), Math.min(...lats)],
				[Math.max(...lons), Math.max(...lats)]
			],
			{ padding: 24, duration: 0 }
		);
	}

	$effect(() => {
		const el = mapEl;
		if (!el) return;
		const m = createKalaMap(el, {
			...untrack(() => ({ longitude: at.lon, latitude: at.lat })),
			zoom: 14
		});
		if (!m) return;
		map = m;
		m.on('load', () => {
			m.addSource('cm-circle', { type: 'geojson', data: circle(at.lat, at.lon, radiusM) });
			m.addSource('cm-centre', { type: 'geojson', data: centre() });
			m.addLayer({
				id: 'cm-fill',
				type: 'fill',
				source: 'cm-circle',
				// theme-lint: data colour (the circle drawn on the base map)
				paint: { 'fill-color': '#2563eb', 'fill-opacity': 0.18 }
			});
			m.addLayer({
				id: 'cm-line',
				type: 'line',
				source: 'cm-circle',
				// theme-lint: data colour (the circle drawn on the base map)
				paint: { 'line-color': '#2563eb', 'line-width': 2 }
			});
			m.addLayer({
				id: 'cm-dot',
				type: 'circle',
				source: 'cm-centre',
				// theme-lint: data colour (the circle drawn on the base map)
				paint: {
					'circle-color': '#2563eb',
					'circle-radius': 5,
					'circle-stroke-color': '#fff',
					'circle-stroke-width': 2
				}
			});
			ready = true;
			m.resize();
			frame();
		});
		m.on('click', (e) => ontap({ lat: e.lngLat.lat, lon: e.lngLat.wrap().lng }));
		return () => {
			ready = false;
			map = null;
			m.remove();
		};
	});

	$effect(() => {
		const data = circle(at.lat, at.lon, radiusM);
		const dot = centre();
		if (!ready || !map) return;
		(map.getSource('cm-circle') as maplibregl.GeoJSONSource).setData(data);
		(map.getSource('cm-centre') as maplibregl.GeoJSONSource).setData(dot);
	});
</script>

<div class="map" bind:this={mapEl}></div>

<style>
	.map {
		height: 200px;
		flex: none;
		background: var(--km-surface-deep);
	}
</style>
