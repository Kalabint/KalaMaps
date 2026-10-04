<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import type { Snippet } from 'svelte';
	import maplibregl from 'maplibre-gl';
	import { createKalaMap } from '$lib/utils/mapInit';
	import 'maplibre-gl/dist/maplibre-gl.css';

	type ViewInit = {
		longitude: number;
		latitude: number;
		zoom: number;
		pitch?: number;
		bearing?: number;
	};

	let {
		initialViewState,
		onmapready,
		overlay,
		children,
		insetBottom = 0,
		insetTop = 0,
		insetLeft = 0,
		background,
		buildings3d = true
	}: {
		initialViewState: ViewInit;
		/** Called once the map is ready. Return a cleanup fn that runs on destroy. */
		onmapready?: (map: maplibregl.Map, container: HTMLDivElement) => (() => void) | void;
		/** Rendered inside the map container div. Receives `map | null`. */
		overlay?: Snippet<[maplibregl.Map | null]>;
		/** Rendered outside the map container (sidebar, panels). */
		children?: Snippet;
		/** Pixels kept free below the map for a docked panel; the map resizes to what is left. */
		insetBottom?: number;
		/** Pixels kept free above and left of the map for a filter bar and a tool rail. */
		insetTop?: number;
		insetLeft?: number;
		/** CSS background of the map container: shows where the canvas is transparent,
		 * before the style draws and after a canvas resize. */
		background?: string;
		/** The basemap's extruded buildings (building-3d, from z14). Off where a
		 * page's own layer would fight them for the same pixels. */
		buildings3d?: boolean;
	} = $props();

	let mapContainer: HTMLDivElement;
	let map = $state<maplibregl.Map | null>(null);
	let mapReadyCleanup: (() => void) | null = null;
	let firstSize: ResizeObserver | null = null;

	onMount(() => {
		const m = createKalaMap(mapContainer, initialViewState);
		m.on('load', () => m.resize());
		if (!buildings3d) {
			m.on('style.load', () => {
				if (m.getLayer('building-3d')) m.setLayoutProperty('building-3d', 'visibility', 'none');
			});
		}
		// MapLibre skips the first size its ResizeObserver reports. The insets
		// reach the container after the map is made, so that first report is the
		// inset size, and the map kept the full-window size and centre until the
		// resize on 'load', which waits for every source (the heat tiles among
		// them). This observer takes that first report. Not an $effect: resize()
		// fires the move events, and every state their handlers read would become
		// a dependency, resizing (and so ending a drag) on each move.
		firstSize = new ResizeObserver(() => {
			firstSize?.disconnect();
			firstSize = null;
			m.resize();
		});
		firstSize.observe(mapContainer);
		map = m;
		// Verification hook: headless checks (puppeteer) read camera
		// state through this handle; nothing in the app itself uses it.
		(window as unknown as Record<string, unknown>).__kalaMap = m;
		const result = onmapready?.(m, mapContainer);
		if (typeof result === 'function') mapReadyCleanup = result;
	});

	onDestroy(() => {
		firstSize?.disconnect();
		mapReadyCleanup?.();
		map?.remove();
		map = null;
	});
</script>

<div
	class="page-container"
	class:docked={insetBottom > 0}
	class:framed={insetTop > 0 || insetLeft > 0}
>
	<div
		class="map-container"
		style:bottom="{insetBottom}px"
		style:top="{insetTop}px"
		style:left="{insetLeft}px"
		style:background
		bind:this={mapContainer}
	>
		{#if overlay}
			{@render overlay(map)}
		{/if}
	</div>
	{#if children}
		{@render children()}
	{/if}
</div>

<style>
	:global(body) {
		margin: 0;
		padding: 0;
	}
	.page-container {
		position: fixed;
		inset: 0;
		overflow: hidden;
	}
	.map-container {
		position: absolute;
		inset: 0;
	}
	.page-container.docked {
		background: #111;
	}

	/* ≤1023px the TopBar/BottomMenu span the full width (56px each) — shift the
	   maplibre control containers clear of them. */
	@media (max-width: 1023px) {
		.map-container :global(.maplibregl-ctrl-top-left),
		.map-container :global(.maplibregl-ctrl-top-right) {
			top: 56px;
		}
		.map-container :global(.maplibregl-ctrl-bottom-left),
		.map-container :global(.maplibregl-ctrl-bottom-right) {
			bottom: 56px;
		}
		/* Docked: the map ends above the dock, clear of the BottomMenu. */
		.docked .map-container :global(.maplibregl-ctrl-bottom-left),
		.docked .map-container :global(.maplibregl-ctrl-bottom-right) {
			bottom: 0;
		}
	}

	/* Framed: the filter bar and the rail sit outside the map, so nothing overlaps its controls. */
	.framed .map-container :global(.maplibregl-ctrl-top-left),
	.framed .map-container :global(.maplibregl-ctrl-top-right) {
		top: 0;
	}
	.framed .map-container :global(.maplibregl-ctrl-bottom-left) {
		left: 0;
		bottom: 0;
	}

	/* ≥1024px the scale lives bottom-left (mapInit) — clear of the floating
	   sidebar column (pages with a wider one override --sidebar-width) and
	   raised level with the sidebar's bottom-menu row, not the viewport edge. */
	@media (min-width: 1024px) {
		.map-container :global(.maplibregl-ctrl-bottom-left) {
			left: var(--sidebar-width, 400px);
			bottom: 20px;
		}
	}
</style>
