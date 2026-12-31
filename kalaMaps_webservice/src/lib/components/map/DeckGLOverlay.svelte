<script lang="ts">
	import { onMount, onDestroy, createEventDispatcher } from 'svelte';
	import type * as maplibregl from 'maplibre-gl';
	import { type PickingInfo } from '@deck.gl/core';
	// Layer types that the factory function might create
	import { MVTLayer, TileLayer, H3HexagonLayer, TripsLayer } from '@deck.gl/geo-layers';
	// The tile decoder's worker ships with the app. Left unset, loaders.gl fetches it from unpkg.com.
	import mvtWorkerUrl from '@loaders.gl/mvt/mvt-worker.js?url';
	// Import specific layer types we need
	import { ScatterplotLayer, PathLayer } from '@deck.gl/layers';
	// Extensions that might be used in configs
	import { MapLibreOverlay } from '@deck.gl/maplibre';
	import type { Layer } from '@deck.gl/core';
	import type { ScatterEntry } from '$lib/stores/shared';

	// deck.gl draws a layer at opacity ** (1 / 2.2) (its layer uniforms): a fade's alpha is
	// raised by this, so the alpha drawn is the one fade.ts gives.
	const DECK_OPACITY_GAMMA = 2.2;
	const CELL_FADE = new TileFadeExtension();
	/** Cell tiles answered from memory, by their data: they show at once. */
	const fromMemory = new WeakSet<object>();
	const FLAT_PARAMETERS = { depthCompare: 'always', depthWriteEnabled: false } as const;
	import { inMemory, loadTile, recordDeckTile } from '$lib/utils/tileCache';
	import { TileFadeExtension, fadeNewTile } from '$lib/utils/tileFade';
	import { deckFader, stackedAlpha } from '$lib/utils/fade';
	import { levelStays, watchWheel } from '$lib/utils/wheelLevel';
	import { onDarkMap } from '$lib/utils/trackLine';
	import { mapDark } from '$lib/theme';

	import { TrackChevronLayer } from '$lib/utils/chevronLayer';

	// --- Props ---
	// Map instance (REQUIRED)
	export let map: maplibregl.Map | null = null;
	// Layer configurations passed from the parent (REQUIRED).
	// Heterogeneous deck.gl config bags whose `props` are spread straight into
	// layer constructors; precise typing fights the dynamic factory below.
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	export let layerConfigs: any[] = [];
	// Does this page currently consume a pick? Picking is not free and not only a
	// hover cost: deck runs a SYNCHRONOUS readPixels inside its pointerdown handler,
	// and mjolnir only emits the `click` this component dispatches when pointerdown
	// and pointerup land inside the click recogniser's `time` of each other (5000 ms,
	// see the overlay's options), measured on the clock at handler-run time. A page that hands every layer to the picker while
	// nothing listens therefore loses map clicks, not just frames. Set false while
	// no featureClick/hover consumer is armed.
	export let picking = true;

	// --- Internal State ---
	let deckOverlay: MapLibreOverlay | null = null;
	let unwatchWheel = () => {};
	let layers: Layer[] = []; // This will hold the generated Deck.GL layers
	// luma.gl watches the canvas's pixel ratio with a media query listener that deck's
	// finalize leaves on the window: it held every left map with its loaded tiles.
	let canvasWatch: { destroy(): void } | null | undefined;

	// deck.gl runs a per-frame GPU picking readPixels for autoHighlight / onHover —
	// the pan-lag hotspot (a drag-pan cost ~43% of the main thread to readPixels).
	// Switch picking off for the duration of a USER gesture and restore it the instant
	// the gesture ends. Only user gestures carry e.originalEvent; programmatic camera
	// moves (follow-cam, url-sync, flyTo/easeTo) do NOT — so scripted motion never
	// touches picking, and user interaction is never fought.
	let userMoving = false;
	function onUserMoveStart(e: { originalEvent?: unknown }) {
		if (!e?.originalEvent || userMoving) return;
		userMoving = true; // reactive → layers rebuild with picking off
	}
	function onMoveEnd() {
		if (!userMoving) return;
		userMoving = false; // reactive → picking restored
	}

	// With the graphics context away no shader compiles, so no layer is built. MapShell
	// makes the map, and with it this component, again when the context is back.
	let contextLost = false;
	function onContextLost() {
		contextLost = true;
	}

	const dispatch = createEventDispatcher();

	// --- Reactive Layer Generation ---
	// Every layer fades in when it appears and out when it goes (fade.ts deckFader):
	// a layer leaving the list is drawn on, unpickable, in its place until its fade
	// ends. While a fade runs the layers are rebuilt each frame with their opacity.
	const fader = deckFader();
	let frame: number | null = null;
	let beginQueued = false;
	function draw(
		configs = layerConfigs,
		suppressPicking = userMoving || !picking,
		onDark = $mapDark
	): void {
		if (frame !== null) cancelAnimationFrame(frame);
		frame = null;
		if (contextLost) return;
		const f = fader.frame(onDark ? configs.flatMap(onDarkMap) : configs, performance.now());
		layers = f.layers
			.map(({ config, alpha, leaving }) => {
				const layer = createLayer(config, suppressPicking || leaving);
				if (!layer || alpha >= 1) return layer;
				const drawn = config.stacked ? stackedAlpha(alpha) : alpha;
				return layer.clone({ opacity: layer.props.opacity * drawn ** DECK_OPACITY_GAMMA });
			})
			.filter((layer): layer is Layer => layer !== null);
		deckOverlay?.setProps({ layers });
		takeOverLayers();
		if (f.waiting && !beginQueued && map) {
			// The frame that first draws them, then the one after: their fade starts there.
			beginQueued = true;
			map.once('render', () =>
				requestAnimationFrame(() => {
					beginQueued = false;
					fader.begin(performance.now());
					schedule();
				})
			);
		}
		if (f.running) schedule();
	}
	/**
	 * deck.gl takes new layers over in its own animation frame only, so a map draw
	 * before that would show the old ones: the playback marker a frame behind the
	 * follow camera. It has no public call for this; where these internals are
	 * missing, nothing happens (pinned by deckLayerTakeover.test.ts).
	 */
	function takeOverLayers(): void {
		const overlay = deckOverlay as unknown as {
			_deck?: { layerManager?: { updateLayers?: () => void } | null };
		} | null;
		overlay?._deck?.layerManager?.updateLayers?.();
	}
	function schedule(): void {
		if (frame === null && deckOverlay) frame = requestAnimationFrame(() => draw());
	}
	// Runs whenever layerConfigs, either picking gate or the map's mode changes.
	$: draw(layerConfigs, userMoving || !picking, $mapDark);

	// --- Layer Factory Function ---
	// Creates a Deck.GL layer instance based on a config object
	// config is one heterogeneous layer bag; see the layerConfigs note above.
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	function createLayer(config: any, suppressPicking = false): Layer | null {
		if (!config || !config.id || !config.type) {
			console.warn('DeckGLOverlay: Invalid layer config provided', config);
			return null;
		}

		// Applied LAST in every layer constructor so it wins over config / commonProps:
		// while a user gesture is in flight, no layer is pickable, so deck.gl skips the
		// per-frame picking pass and its readPixels entirely.
		const pickOverride = suppressPicking ? { pickable: false, autoHighlight: false } : {};

		// Common props extracted from config, with defaults
		const commonProps = {
			id: config.id,
			// Top-level `data`, not just config.props.data. The guard below reads
			// commonProps.data, so a layer carrying its data at the top level was
			// dropped before its constructor ever saw it: PathLayer survived only
			// because its case spreads `config` as well.
			data: config.data,
			visible: config.visible ?? true,
			pickable: config.pickable ?? true,
			autoHighlight: config.autoHighlight ?? true,
			highlightColor: config.highlightColor ?? [255, 255, 0, 255],
			onClick: (info: PickingInfo) => {
				if (info.object) {
					dispatch('featureClick', {
						feature: info.object,
						coordinate: info.coordinate,
						layer: info.layer
					});
				}
			},
			// Pass through any other props defined in the config
			...config.props, // Allows passing arbitrary props like data, accessors, etc.
			extensions: config.extensions ?? [],
			updateTriggers: config.updateTriggers ?? {}
		};
		// Interleaved deck layers get depthWriteEnabled and depthCompare 'less-equal'
		// (@deck.gl/maplibre deck-utils); flat layers draw in layer order instead.
		// `depthTest: true`, or an extruded layer, keeps the depth test.
		const keepDepth = config.depthTest ?? Boolean(commonProps.extruded);
		commonProps.parameters = { ...(keepDepth ? {} : FLAT_PARAMETERS), ...commonProps.parameters };

		// Ensure data exists for layers that require it
		if (
			!commonProps.data &&
			(config.type === 'ScatterplotLayer' ||
				config.type === 'MVTLayer' ||
				config.type === 'H3HexagonLayer')
		) {
			// Warn unless the layer was switched off on purpose: a config that merely
			// omits `visible` must not be dropped in silence.
			if (config.visible !== false) {
				console.warn(`DeckGLOverlay: Layer '${config.id}' of type '${config.type}' has no data.`);
			}
			return null;
		}

		switch (config.type) {
			case 'MVTLayer':
				// layerClass: a config may swap in an MVTLayer subclass (the track cloud's tile fade).
				return new (config.layerClass ?? MVTLayer)({
					...commonProps,
					...config,
					...pickOverride,
					// A turning wheel asks for no tiles of the levels it only passes.
					tileWait: map && ((signal: AbortSignal) => levelStays(map!, signal)),
					loadOptions: {
						...config.loadOptions,
						mvt: { ...config.loadOptions?.mvt, workerUrl: mvtWorkerUrl }
					}
				});

			case 'H3HexagonLayer':
				return new H3HexagonLayer({ ...commonProps, ...config, ...pickOverride });

			case 'ScatterplotLayer':
				return new ScatterplotLayer({
					...config,
					...commonProps,
					// config.props first, then the top level, then the default. PathLayer
					// spreads `...config` LAST, so a config written with its styling at the
					// top level works there; the lines below must not overwrite it with the
					// default.
					getPosition:
						commonProps.getPosition ?? config.getPosition ?? ((d: ScatterEntry) => d.position),
					getRadius:
						commonProps.getRadius ?? config.getRadius ?? ((d: ScatterEntry) => d.size ?? 5),
					getFillColor:
						commonProps.getFillColor ??
						config.getFillColor ??
						((d: ScatterEntry) => d.color ?? [255, 0, 0, 255]),
					radiusMinPixels: commonProps.radiusMinPixels ?? config.radiusMinPixels ?? 2,
					radiusMaxPixels: commonProps.radiusMaxPixels ?? config.radiusMaxPixels ?? 5,
					...pickOverride
				});

			case 'PathLayer':
				return new PathLayer({ ...commonProps, ...config, ...pickOverride });

			case 'TrackChevrons':
				// Never pickable: a tap belongs to the line under it (chevronLayer.ts).
				return new TrackChevronLayer({ ...commonProps, ...config, pickable: false });

			case 'TripsLayer':
				return new (config.layerClass ?? TripsLayer)({
					...commonProps,
					...config,
					...pickOverride
				});

			// TileLayer wrapping H3HexagonLayer — server returns [{h3_index, n, p50, mean_speed}] JSON,
			// DeckGL computes hex boundaries client-side (no PostGIS geometry needed).
			case 'TiledH3HexagonLayer': {
				// Capture props at construction time for the renderSubLayers closure.
				// updateTriggers on the TileLayer forces new sub-layer instances when
				// extruded/colorMode/etc change, so cached tiles re-render correctly.
				const hexFillColor = commonProps.getFillColor;
				const hexElevation = commonProps.getElevation ?? 0;
				const hexExtruded = commonProps.extruded ?? false;
				const hexElevScale = commonProps.elevationScale ?? 1;
				const hexOpacity = commonProps.opacity ?? 0.7;
				const tileTemplate = String(commonProps.data);
				// The cells answer their own pointer events (onHover/onClick in config.props),
				// and only while the config is pickable: its sub-layers follow it.
				const tilePickable = suppressPicking ? false : (commonProps.pickable ?? true);
				return new TileLayer({
					id: config.id,
					data: commonProps.data,
					// Fires when every visible tile for the CURRENT data URL is loaded —
					// the heatmap player gates bin advancement on it (a fixed interval
					// outran deck's layer rebuild and frames never showed).
					onViewportLoad: commonProps.onViewportLoad,
					// Which cached tiles are drawn (sameSizeRefinement); absent = deck's own rule.
					refinementStrategy: commonProps.refinementStrategy,
					// Cache-first tile load, ahead of the hours being warmed: the prefetcher
					// asks loadTile for EXACTLY these URLs (it mirrors the indices recorded
					// here), so bin scrubs over warmed data cost zero network.
					// eslint-disable-next-line @typescript-eslint/no-explicit-any
					getTileData: async (tile: any) => {
						const { x, y, z } = tile.index;
						recordDeckTile(z, x, y);
						const url = tileTemplate
							.replace('{z}', String(z))
							.replace('{x}', String(x))
							.replace('{y}', String(y));
						const held = inMemory(url);
						const data = await loadTile(url, tile.signal, true);
						if (data && held) fromMemory.add(data);
						return data;
					},
					// A tile's cells fade in where the map had none (tileFade.ts).
					// eslint-disable-next-line @typescript-eslint/no-explicit-any
					onTileLoad: (tile: any) => fadeNewTile(tile, fromMemory.has(tile.content)),
					pickable: tilePickable,
					autoHighlight: tilePickable && (commonProps.autoHighlight ?? true),
					highlightColor: commonProps.highlightColor ?? [255, 255, 255, 80],
					updateTriggers: config.updateTriggers ?? {},
					parameters: commonProps.parameters,
					onClick: commonProps.onClick,
					onHover: commonProps.onHover,
					// props are deck.gl TileLayer sub-layer props, spread into the H3 layer.
					// eslint-disable-next-line @typescript-eslint/no-explicit-any
					renderSubLayers: (props: any) => {
						if (!props.data) return null;
						return new H3HexagonLayer({
							...props,
							id: `${props.id}-hex`,
							extensions: [CELL_FADE],
							tileFade: props.tile.fade,
							data: props.data,
							getHexagon: (d: { h3_index: string }) => d.h3_index,
							getFillColor: hexFillColor,
							getElevation: hexElevation,
							extruded: hexExtruded,
							elevationScale: hexElevScale,
							// The TileLayer's own opacity is its fade (deckFader).
							opacity: hexOpacity * (props.opacity ?? 1),
							pickable: tilePickable,
							autoHighlight: tilePickable && (commonProps.autoHighlight ?? true),
							highlightColor: commonProps.highlightColor ?? [255, 255, 255, 80],
							wireframe: false,
							// Full tessellation. 0.9 read as a nice grid at low zoom, but the
							// seam scales with the on-screen cell: at z18 a res-12 cell is
							// ~150px, so 10% became a fat visible gap between adjacent cells.
							coverage: 1,
							material: false,
							updateTriggers: config.updateTriggers ?? {}
						});
					}
					// deck.gl TileLayer config typing doesn't cover this shape; cast through.
					// eslint-disable-next-line @typescript-eslint/no-explicit-any
				} as any);
			}

			default:
				console.warn(
					`DeckGLOverlay: Unsupported layer type '${config.type}' for id '${config.id}'`
				);
				return null;
		}
	}

	// --- Lifecycle ---
	onMount(() => {
		if (map) {
			deckOverlay = new MapLibreOverlay({
				onClick: (info, event) => {
					dispatch('click', { info, event });
				},
				// Hover picking already runs for autoHighlight; this only surfaces it.
				onHover: (info, event) => {
					dispatch('hover', { info, event });
				},
				onDeviceInitialized: (device) => {
					canvasWatch = device.canvasContext;
				},
				// deck.gl picks a 1x1 px region by default. The trip-replay route is a 2-3 px
				// line, so hitting it needed pixel-perfect aim — clicking the track to seek
				// there simply did not work. Widen the pick to a small disc around the cursor.
				pickingRadius: 8,
				// deck's own tap rules drop a finger's tap: its pan starts beyond 1 px and
				// cancels the click, and a click may last 250 ms at most. 9 px is the
				// click recogniser's own movement limit. No layer listens to deck's drag.
				// The click length is counted when the page handles the events, deck's own
				// synchronous pick included (seconds after a load on a slow machine), so it
				// cannot tell a slow page from a long press. Nothing answers a long press on
				// the map: 5000 ms only keeps the limit out of the way.
				eventRecognizerOptions: { pan: { threshold: 9 }, click: { time: 5000 } },
				interleaved: true,
				// luma.gl lays a white box with the shader's source over the page when one
				// fails to compile or link: for development only.
				deviceProps: { debugShaders: import.meta.env.DEV ? 'errors' : 'never' },
				layers: layers // Initial layers
			});
			map.addControl(deckOverlay);
			unwatchWheel = watchWheel(map);
			// Gate deck.gl picking on real user gestures only (see userMoving).
			map.on('movestart', onUserMoveStart);
			map.on('moveend', onMoveEnd);
			map.on('webglcontextlost', onContextLost);
			// console.log("DeckGLOverlay Mounted and added to map");
		} else {
			console.error('DeckGLOverlay: Map instance not provided on mount.');
		}
	});

	onDestroy(() => {
		// At once: the map is going, nothing waits for a fade.
		if (frame !== null) cancelAnimationFrame(frame);
		frame = null;
		map?.off('movestart', onUserMoveStart);
		map?.off('moveend', onMoveEnd);
		map?.off('webglcontextlost', onContextLost);
		unwatchWheel();
		// Clean up Deck instance and remove control from map
		if (deckOverlay) {
			map?.removeControl(deckOverlay);
			deckOverlay.finalize();
			deckOverlay = null;
			canvasWatch?.destroy();
			// console.log('DeckGLOverlay destroyed');
		}
	});
</script>

<!-- This component doesn't render any DOM itself -->
