<!--
	A small, self-contained map that frames a set of tracks.

	Composed from the app's existing pieces rather than a second map stack:
	createKalaMap (mapInit.ts) for the MapLibre instance — the same style and
	controls as /map and /trip-replay — and DeckGLOverlay for the layers. So a
	tile style fix or a picking change lands here too, instead of forking.

	Unlike MapShell this is a PANEL, not a page: it owns one fixed-size
	container, adds no chrome, and controls the camera itself because the thing
	being framed is a known set of points rather than a place the user is
	already looking at.

	THE CONTAINER IS RENDERED UNCONDITIONALLY. Gating it on `tracks` breaks the
	map: onMount runs on the first render, when the tracks that justify the
	panel have not arrived yet, so the element is absent and createKalaMap is
	called with undefined ("must be a String or HTMLElement"). The panel is
	mounted by the CALLER only when there is something to draw, so this
	component can always assume it has a container.
-->
<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import type maplibregl from 'maplibre-gl';
	import { createKalaMap } from '$lib/utils/mapInit';
	import DeckGLOverlay from '$lib/components/map/DeckGLOverlay.svelte';
	import { ViewportManager } from '$lib/utils/viewport/ViewportManager';
	import { ViewportPriority } from '$lib/types/mapbox';
	import { getInitialViewState } from '$lib/utils/viewStateUrl';
	import { viewStateStore } from '$lib/stores/viewState';
	import { get } from 'svelte/store';
	import type { TrackPoint } from '$lib/utils/follow/trackLod';
	import 'maplibre-gl/dist/maplibre-gl.css';

	let {
		tracks,
		layerConfigs = [],
		height = 260
	}: {
		/** One array per track; each is the track's fixes in time order. */
		tracks: TrackPoint[][];
		/** deck.gl config bags, passed straight to DeckGLOverlay. */
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		layerConfigs?: any[];
		height?: number;
	} = $props();

	let container: HTMLDivElement = $state()!;
	let map = $state<maplibregl.Map | null>(null);
	let vm: ViewportManager | null = null;
	let ready = false;

	/**
	 * Frame every track, through the ViewportManager rather than a raw
	 * map.fitBounds.
	 *
	 * The raw call is banned (eslint no-restricted-syntax) for good reason: it
	 * moves the map behind the manager's back, leaving viewStateStore.zoom
	 * stale so any follow session snaps back to the page's initial zoom. The
	 * manager's fitBounds computes the same camera and routes it through the one
	 * mover, so the store and the URL stay correct.
	 */
	function fitTo(points: TrackPoint[]): void {
		if (!vm || points.length === 0) return;
		if (points.length === 1) {
			vm.goTo(
				{ longitude: points[0].lng, latitude: points[0].lat, zoom: 12 },
				ViewportPriority.INITIAL_LOAD
			);
			return;
		}
		const b = points.reduce(
			(acc, p) => ({
				west: Math.min(acc.west, p.lng),
				east: Math.max(acc.east, p.lng),
				south: Math.min(acc.south, p.lat),
				north: Math.max(acc.north, p.lat)
			}),
			{ west: Infinity, east: -Infinity, south: Infinity, north: -Infinity }
		);
		vm.fitBounds(
			[
				[b.west, b.south],
				[b.east, b.north]
			],
			{ padding: 28, maxZoom: 14 }
		);
	}

	onMount(() => {
		// Open on the user's last camera, not null island: there may be no
		// tracks yet (a device that has not moved today), and the panel should
		// still show a place. fitTo takes over as soon as tracks arrive.
		const initial = getInitialViewState(get(viewStateStore));
		const m = createKalaMap(container, initial);
		map = m;
		// Same authority the full map uses, so the panel's camera and the app's
		// view-state store agree.
		vm = new ViewportManager(m, initial);
		m.on('load', () => {
			ready = true;
			// Size is known by now, so the projection has a real viewport.
			fitTo(tracks.flat());
		});
		// The container is sized by the panel, which is laid out after mount;
		// maplibre reads its dimensions at construction, so re-measure once the
		// browser has done that pass.
		const ro = new ResizeObserver(() => m.resize());
		ro.observe(container);
		return () => ro.disconnect();
	});

	onDestroy(() => {
		vm?.destroy();
		vm = null;
		map?.remove();
		map = null;
	});

	// Re-frame when the set of tracks changes (a different day, a device switch),
	// but only once the style exists — fitTo no-ops before that.
	$effect(() => {
		const flat = tracks.flat();
		if (ready) fitTo(flat);
	});
</script>

<div class="trip-map" style:height="{height}px" bind:this={container}>
	{#if map}
		<DeckGLOverlay {map} {layerConfigs} />
	{/if}
</div>

<style>
	.trip-map {
		position: relative;
		width: 100%;
		border-radius: 10px;
		overflow: hidden;
		background: #1a1d21;
	}
	/* The panel's own height is not the map's full-page inset, so drop the
	   navigation control: a zoom widget on a 260px panel costs more than it gives. */
	.trip-map :global(.maplibregl-ctrl-top-right) {
		display: none;
	}
</style>
