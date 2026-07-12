<!-- Token-gated public track view. Standalone MapLibre map (same base style as the
     main map), no app nav/chrome. Draws the share token's device track as a GeoJSON
     line + a marker at the latest fix, fits bounds once, and re-polls every 15s. -->
<script lang="ts">
	import { onMount } from 'svelte';
	import maplibregl from 'maplibre-gl';
	import 'maplibre-gl/dist/maplibre-gl.css';
	import { createKalaMap } from '$lib/utils/mapInit';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	const POLL_MS = 15_000;

	let mapContainer: HTMLDivElement;
	let pointCount = $state<number | null>(null);
	let failed = $state(false);

	// Track endpoint is a child of this page's own path — no need to thread the
	// token through: /w/<token> -> /w/<token>/track.
	const trackUrl = (): string =>
		`${(typeof location !== 'undefined' ? location.pathname : '').replace(/\/+$/, '')}/track`;

	const fmt = (iso: string): string => new Date(iso).toLocaleString();
	const caption = $derived(
		`Gerät ${data.deviceId} · ${fmt(data.viewFrom)} – ${data.viewTo ? fmt(data.viewTo) : 'live'}`
	);

	onMount(() => {
		const map = createKalaMap(mapContainer, { longitude: 0, latitude: 20, zoom: 1 });
		let marker: maplibregl.Marker | null = null;

		async function loadTrack(fit: boolean): Promise<void> {
			try {
				const res = await fetch(trackUrl(), { cache: 'no-store' });
				if (!res.ok) {
					failed = true;
					return;
				}
				failed = false;
				const body = await res.json();
				const positions: { latitude: number; longitude: number }[] = body.positions ?? [];
				const coords = positions.map((p) => [p.longitude, p.latitude]);
				const geojson: GeoJSON.Feature = {
					type: 'Feature',
					geometry: { type: 'LineString', coordinates: coords },
					properties: {}
				};

				const src = map.getSource('track') as maplibregl.GeoJSONSource | undefined;
				if (src) {
					src.setData(geojson);
				} else {
					map.addSource('track', { type: 'geojson', data: geojson });
					map.addLayer({
						id: 'track-line',
						type: 'line',
						source: 'track',
						layout: { 'line-cap': 'round', 'line-join': 'round' },
						paint: { 'line-color': '#0a84ff', 'line-width': 3 }
					});
				}

				const latest = body.latest as { latitude: number; longitude: number } | null;
				if (latest) {
					const ll: [number, number] = [latest.longitude, latest.latitude];
					if (marker) marker.setLngLat(ll);
					else marker = new maplibregl.Marker({ color: '#d9352c' }).setLngLat(ll).addTo(map);
				}

				pointCount = positions.length;

				if (fit && coords.length > 0) {
					const bounds = coords.reduce(
						(acc, c) => acc.extend(c as [number, number]),
						new maplibregl.LngLatBounds(
							coords[0] as [number, number],
							coords[0] as [number, number]
						)
					);
					// Standalone chromeless view — no ViewportManager (no viewState store/URL
					// or follow to keep in sync), so drive the camera directly, like /demo.
					// eslint-disable-next-line no-restricted-syntax
					map.fitBounds(bounds, { padding: 60, maxZoom: 15, duration: 0 });
				}
			} catch {
				failed = true;
			}
		}

		map.on('load', () => void loadTrack(true));
		const poll = setInterval(() => void loadTrack(false), POLL_MS);

		return () => {
			clearInterval(poll);
			marker?.remove();
			map.remove();
		};
	});
</script>

<svelte:head>
	<title>KalaMaps — Gerät {data.deviceId}</title>
</svelte:head>

<div class="view">
	<div class="map" bind:this={mapContainer}></div>
	<div class="caption">
		<span>{caption}</span>
		{#if failed}
			<span class="warn">· Daten nicht verfügbar</span>
		{:else if pointCount === 0}
			<span class="muted">· keine Positionen</span>
		{/if}
	</div>
</div>

<style>
	:global(body) {
		margin: 0;
		padding: 0;
	}
	.view {
		position: fixed;
		inset: 0;
		overflow: hidden;
		background: #0b0d11;
	}
	.map {
		position: absolute;
		inset: 0;
	}
	.caption {
		position: absolute;
		left: 12px;
		bottom: 12px;
		z-index: 2;
		max-width: calc(100vw - 24px);
		padding: 7px 12px;
		border-radius: 8px;
		background: rgba(12, 14, 18, 0.72);
		color: rgba(255, 255, 255, 0.95);
		font:
			500 13px/1.3 -apple-system,
			BlinkMacSystemFont,
			'Segoe UI',
			Roboto,
			sans-serif;
		box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35);
		backdrop-filter: blur(10px);
		-webkit-backdrop-filter: blur(10px);
	}
	.caption .warn {
		color: #ff8a80;
	}
	.caption .muted {
		color: rgba(255, 255, 255, 0.6);
	}
</style>
