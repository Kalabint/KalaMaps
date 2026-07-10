<script lang="ts">
	import { onDestroy } from 'svelte';
	import { get } from 'svelte/store';
	import maplibregl from 'maplibre-gl';
	import { routeEndpoints } from '$lib/stores/shared';
	import { queryOSRMAndDisplayRoute } from '$lib/utils/osrm_router.js';

	// Draggable start/end pins for the shared planner. Driven entirely by the
	// routeEndpoints store, so both consumers (map page, route-analysis) get the
	// same markers, and any re-plan elsewhere (click, endpoint edit, reverse,
	// profile switch) moves them for free. A pin drag re-queries OSRM on release
	// only — dragmove would hammer the routing API for every intermediate frame.
	export let map: maplibregl.Map | null = null;

	const START_COLOR = '#22c55e'; // green: origin
	const END_COLOR = '#ef4444'; // red: destination

	let startMarker: maplibregl.Marker | null = null;
	let endMarker: maplibregl.Marker | null = null;

	function onStartDragEnd() {
		const eps = get(routeEndpoints);
		if (!eps || !startMarker) return;
		const { lng, lat } = startMarker.getLngLat();
		queryOSRMAndDisplayRoute([lng, lat], eps.end);
	}

	function onEndDragEnd() {
		const eps = get(routeEndpoints);
		if (!eps || !endMarker) return;
		const { lng, lat } = endMarker.getLngLat();
		queryOSRMAndDisplayRoute(eps.start, [lng, lat]);
	}

	function ensure(
		marker: maplibregl.Marker | null,
		color: string,
		onDragEnd: () => void,
		m: maplibregl.Map,
		lngLat: [number, number]
	): maplibregl.Marker {
		if (!marker) {
			marker = new maplibregl.Marker({ color, draggable: true });
			// setLngLat BEFORE addTo: addTo projects the marker's position
			// immediately, and a positionless marker throws mid-add.
			marker.setLngLat(lngLat);
			// The map pages lift .maplibregl-canvas to z-index 1, which puts the
			// canvas above sibling markers for hit-testing — without this the
			// canvas swallows every pin click/drag (pans the map instead).
			marker.getElement().style.zIndex = '2';
			marker.on('dragend', onDragEnd);
			marker.addTo(m);
		}
		return marker;
	}

	$: if (map) sync($routeEndpoints, map);

	function sync(eps: { start: [number, number]; end: [number, number] } | null, m: maplibregl.Map) {
		if (!eps) {
			startMarker?.remove();
			endMarker?.remove();
			startMarker = null;
			endMarker = null;
			return;
		}
		startMarker = ensure(startMarker, START_COLOR, onStartDragEnd, m, eps.start);
		endMarker = ensure(endMarker, END_COLOR, onEndDragEnd, m, eps.end);
		// routeEndpoints stores the requested (un-snapped) points, so the pin stays
		// exactly where it was dropped even as the route line snaps to roads.
		startMarker.setLngLat(eps.start);
		endMarker.setLngLat(eps.end);
	}

	onDestroy(() => {
		startMarker?.remove();
		endMarker?.remove();
		startMarker = null;
		endMarker = null;
	});
</script>
