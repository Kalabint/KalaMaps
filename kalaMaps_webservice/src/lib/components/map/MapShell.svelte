<script lang="ts">
	import { noticeClear } from '$lib/notices/place';
	import { onMount, onDestroy, tick, untrack } from 'svelte';
	import type { Snippet } from 'svelte';
	import { get } from 'svelte/store';
	import { beforeNavigate } from '$app/navigation';
	import * as maplibregl from 'maplibre-gl';
	import { createKalaMap } from '$lib/utils/mapInit';
	import { noWebgl, watchDrawing, type Undrawable } from '$lib/utils/mapUndrawable';
	import { FADE, fadeTo } from '$lib/utils/fade';
	import { viewStateStore, registerCamera, commitViewState } from '$lib/stores/viewState';
	import { cancelPendingUrlUpdate, flushViewStateToUrl } from '$lib/utils/viewStateUrl';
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
	/** The corners with the scale and the credit line, which the notice pill keeps clear of. */
	let corners: ReturnType<typeof noticeClear>[] = [];
	let releaseCamera = () => {};
	let undrawable = $state.raw<Undrawable | null>(null);

	onMount(() => build(initialViewState));

	function cannotDraw(why: Undrawable): void {
		undrawable = why;
		// The one trace left in the console once the map is gone.
		console.error(`[map] not drawn: ${why.report}`);
	}

	function build(view: ViewInit): void {
		undrawable = null;
		const m = createKalaMap(mapContainer, view, (e) => cannotDraw(noWebgl(e)));
		if (!m) return;
		watchDrawing(m, (why) => {
			cannotDraw(why);
			// Not from inside the frame that failed. No new map: after a graphics
			// crash it would only crash the graphics again.
			queueMicrotask(() => void drop(m));
		});
		m.on('load', () => m.resize());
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
		releaseCamera = registerCamera(() => {
			const c = m.getCenter();
			return {
				longitude: c.lng,
				latitude: c.lat,
				zoom: m.getZoom(),
				pitch: m.getPitch(),
				bearing: m.getBearing()
			};
		});
		corners.forEach((c) => c.destroy());
		corners = [
			...mapContainer.querySelectorAll(
				'.maplibregl-ctrl-bottom-left, .maplibregl-ctrl-bottom-right'
			)
		].map((el) => noticeClear(el));
		// Verification hook: headless checks (puppeteer) read camera
		// state through this handle; nothing in the app itself uses it.
		(window as unknown as Record<string, unknown>).__kalaMap = m;
		// A GPU process crash (a phone's browser in the background) loses the WebGL
		// context. MapLibre restores its style but not the custom layers (deck.gl,
		// fog, flow): the map is made again where it was, and every page sets itself
		// up on it as on a load.
		m.on('webglcontextrestored', () => void revive(m));
		const result = onmapready?.(m, mapContainer);
		if (typeof result === 'function') mapReadyCleanup = result;
	}

	async function revive(old: maplibregl.Map): Promise<void> {
		if (map !== old) return;
		const c = old.getCenter();
		const view = {
			longitude: c.lng,
			latitude: c.lat,
			zoom: old.getZoom(),
			pitch: old.getPitch(),
			bearing: old.getBearing()
		};
		await drop(old);
		build(view);
	}

	/** Takes the map away, with what the page and the overlays put on it. */
	async function drop(old: maplibregl.Map): Promise<void> {
		if (map !== old) return;
		// The overlays (deck.gl) leave while the old map still holds their controls.
		map = null;
		await tick();
		firstSize?.disconnect();
		firstSize = null;
		mapReadyCleanup?.();
		mapReadyCleanup = null;
		releaseCamera();
		old.remove();
		styleLoaded = false;
		lastInset = null;
	}

	// The extruded buildings follow the prop: on the style as it loads (a revived
	// map loads it again) and whenever the prop changes, as when an overlay that
	// asks for them off is switched on over /map. A change fades (fade.ts): the
	// opacity goes to 0 and the layer is hidden after, or shows and goes back to the
	// style's own opacity.
	const BUILDINGS = 'building-3d';
	const buildingsOpacity = new WeakMap<maplibregl.Map, unknown>();
	$effect(() => {
		const m = map;
		const on = buildings3d;
		if (!m) return;
		let timer: ReturnType<typeof setTimeout> | null = null;
		const apply = (ms: number) => {
			if (!m.getLayer(BUILDINGS)) return;
			const P = 'fill-extrusion-opacity';
			if (!buildingsOpacity.has(m)) buildingsOpacity.set(m, m.getPaintProperty(BUILDINGS, P) ?? 1);
			const full = buildingsOpacity.get(m);
			// Unset reads as visible; writing it anyway would be a style change.
			const visible = (m.getLayoutProperty(BUILDINGS, 'visibility') ?? 'visible') === 'visible';
			if (on) {
				if (!visible) m.setLayoutProperty(BUILDINGS, 'visibility', 'visible');
				if (m.getPaintProperty(BUILDINGS, P) !== full) fadeTo(m, BUILDINGS, full, ms);
			} else if (visible) {
				fadeTo(m, BUILDINGS, 0, ms);
				const hide = () => m.setLayoutProperty(BUILDINGS, 'visibility', 'none');
				if (ms) timer = setTimeout(hide, ms);
				else hide();
			}
		};
		const onStyle = () => apply(0);
		apply(FADE.ms);
		m.on('style.load', onStyle);
		return () => {
			m.off('style.load', onStyle);
			if (timer) clearTimeout(timer);
		};
	});

	// Leaving a map page writes its camera as it is (commitViewState) into the URL
	// of the entry being left, so Back lands where the map was. The camera's URL write
	// is debounced (viewStateUrl), and its timer would otherwise land the old camera on
	// the next page's URL. On a popstate the browser is already on the destination
	// entry, so nothing is written into it.
	beforeNavigate((nav) => {
		cancelPendingUrlUpdate();
		commitViewState();
		if (nav.type === 'popstate') return;
		const v = get(viewStateStore);
		// 0/0 is viewStateStore's never-written value.
		if (v.longitude !== 0 || v.latitude !== 0) flushViewStateToUrl(v);
	});

	onDestroy(() => {
		firstSize?.disconnect();
		corners.forEach((c) => c.destroy());
		mapReadyCleanup?.();
		releaseCamera();
		map?.remove();
		map = null;
	});

	// A changed inset moves one edge of the map (a panel hidden, the rail
	// folded, the dock dragged). The engine keeps the centre through the resize,
	// which slides the whole picture by half the change; panning by that half
	// keeps what is on screen where it was. The resize clears the canvas and
	// draws the next frame, so the redraw on it skips one blank frame. Before
	// the style has loaded nothing is drawn: the first layout keeps the initial
	// camera centred. A camera already moving (a gesture, an animation) is left
	// to it.
	let styleLoaded = false;
	let lastInset: [number, number, number] | null = null;
	$effect(() => {
		const inset: [number, number, number] = [insetTop, insetLeft, insetBottom];
		const prev = lastInset;
		lastInset = inset;
		const m = map;
		if (!m) return;
		if (!styleLoaded) {
			m.once('style.load', () => (styleLoaded = true));
			return;
		}
		if (!prev || m.isMoving()) return;
		const dx = (inset[1] - prev[1]) / 2;
		const dy = (inset[0] - prev[0] - (inset[2] - prev[2])) / 2;
		if (!dx && !dy) return;
		// panBy fires the move events now: untracked, so what their handlers read
		// does not become a dependency of this effect (see the observer in onMount).
		untrack(() => {
			m.panBy([dx, dy], { duration: 0 });
			m.once('resize', () => m.redraw());
		});
	});
</script>

<div
	class="page-container"
	style:--map-glide="{FADE.ms}ms"
	class:docked={insetBottom > 0}
	class:framed={insetTop > 0 || insetLeft > 0}
	class:undrawn={undrawable}
>
	<div
		class="map-container"
		style:bottom="{insetBottom}px"
		style:top="{insetTop}px"
		style:left="{insetLeft}px"
		style:background
		bind:this={mapContainer}
		use:noticeClear={'map'}
	>
		{#if overlay}
			{@render overlay(map)}
		{/if}
	</div>
	{#if children}
		{@render children()}
	{/if}
	{#if undrawable}
		<div class="undrawable" style:top="{insetTop}px" style:left="{insetLeft}px">
			<div class="undrawable-card" role="alert">
				<h2>This browser can't draw the map</h2>
				{#if undrawable.cause === 'webgl'}
					<p>
						The map needs WebGL 2, and this browser has it switched off or doesn't support it. Turn
						on hardware acceleration in its settings, or open KalaMaps in another browser.
					</p>
				{:else}
					<p>
						The browser's graphics stopped working while the map was being drawn. Reload the page.
						If it happens again, open KalaMaps in a newer version of this browser or in another one.
					</p>
				{/if}
				<code>{undrawable.report}</code>
			</div>
		</div>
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
	/* Without a map the layout's light page ground would show through. */
	.page-container.docked,
	.page-container.undrawn {
		background: var(--km-surface-deep);
	}

	/* The middle of the free map: right of the column, between the bars. */
	.undrawable {
		position: absolute;
		right: 0;
		bottom: 0;
		display: flex;
		padding: 16px;
		overflow-y: auto;
		pointer-events: none;
		/* Over what the page lays on the map, under its column and sheets. */
		z-index: 500;
	}
	@media (width < 1024px) {
		.undrawable {
			padding-block: 72px;
		}
	}
	@media (min-width: 1024px) {
		.undrawable {
			padding-left: calc(var(--km-column, 0px) - 2 * var(--km-panel-gone, 0px) + 16px);
		}
	}
	.undrawable-card {
		margin: auto;
		max-width: 360px;
		padding: 18px 20px;
		background: var(--km-card);
		border: 1px solid var(--km-card-border);
		border-radius: 8px;
		box-shadow: 0 2px 10px var(--km-shadow-45);
		color: var(--km-text);
		font-size: 14px;
		line-height: 1.5;
		pointer-events: auto;
	}
	.undrawable-card h2 {
		margin: 0 0 8px;
		font-size: 16px;
		font-weight: 600;
		color: var(--km-text-strong);
	}
	.undrawable-card p {
		margin: 0 0 12px;
	}
	.undrawable-card code {
		display: block;
		font-size: 11px;
		color: var(--km-text-muted);
		overflow-wrap: anywhere;
		user-select: all;
	}

	/* Below 1024px the TopBar/BottomMenu span the full width (56px each) — shift the
	   maplibre control containers clear of them. */
	@media (width < 1024px) {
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
		left: var(--km-column, 0px);
		bottom: 0;
	}

	/* ≥1024px the scale lives bottom-left (mapInit), beside the sidebar column, its foot level with
	   the panel's: the strip below is the credit line's. It has this one place, whatever else is on
	   the map: the device card stands above it where they would meet. */
	@media (min-width: 1024px) {
		.map-container :global(.maplibregl-ctrl-bottom-left) {
			left: calc(var(--km-column, 0px) + 10px);
			bottom: 20px;
			transition: left var(--map-glide) ease;
		}
		/* Under the card's foot: the insights layout's scale is in the map's corner. */
		.framed .map-container :global(.maplibregl-ctrl-scale) {
			margin-bottom: 6px;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.map-container :global(.maplibregl-ctrl-bottom-left) {
			transition: none;
		}
	}
</style>
