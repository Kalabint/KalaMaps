<script lang="ts">
	import { onDestroy } from 'svelte';
	import { get } from 'svelte/store';
	import * as maplibregl from 'maplibre-gl';
	import { routeEndpoints, routePoints } from '$lib/stores/shared';
	import { queryOSRMAndDisplayRoute } from '$lib/utils/osrm_router.js';

	// Draggable start/end pins for the shared planner. Driven by the
	// routeEndpoints store, so both consumers (map page, route-analysis) get the
	// same markers, and any re-plan elsewhere (click, endpoint edit, reverse,
	// profile switch) moves them for free. A pin drag re-queries OSRM on release
	// only — dragmove would hammer the routing API for every intermediate frame.
	// Before endpoints exist, a pending first press (routePoints[0]) shows just
	// the start pin; dragging it then rewrites routePoints instead of re-querying.
	export let map: maplibregl.Map | null = null;

	// theme-lint: data colour (route start marker)
	const START_COLOR = '#22c55e'; // green: origin
	// theme-lint: data colour (route end marker)
	const END_COLOR = '#ef4444'; // red: destination

	let startMarker: maplibregl.Marker | null = null;
	let endMarker: maplibregl.Marker | null = null;

	function onStartDragEnd() {
		if (!startMarker) return;
		const { lng, lat } = startMarker.getLngLat();
		const eps = get(routeEndpoints);
		if (eps) {
			queryOSRMAndDisplayRoute([lng, lat], eps.end);
		} else {
			// Pending pin only: rewrite the stored first press so the eventual
			// route starts from where the pin was dropped.
			routePoints.set([[lng, lat]]);
		}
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

	$: if (map) sync($routeEndpoints, $routePoints, map);

	function sync(
		eps: { start: [number, number]; end: [number, number] } | null,
		pts: [number, number][],
		m: maplibregl.Map
	) {
		// eps wins over pts: the second click sets routeEndpoints BEFORE clearing
		// routePoints, so the pending start marker is reused, not recreated.
		// Both stores hold requested (un-snapped) points, so a pin stays exactly
		// where it was dropped even as the route line snaps to roads.
		const start = eps?.start ?? pts[0];
		if (start) {
			startMarker = ensure(startMarker, START_COLOR, onStartDragEnd, m, start);
			startMarker.setLngLat(start);
		} else {
			startMarker?.remove();
			startMarker = null;
		}
		if (eps) {
			endMarker = ensure(endMarker, END_COLOR, onEndDragEnd, m, eps.end);
			endMarker.setLngLat(eps.end);
		} else {
			endMarker?.remove();
			endMarker = null;
		}
	}

	onDestroy(() => {
		startMarker?.remove();
		endMarker?.remove();
		startMarker = null;
		endMarker = null;
	});
</script>
