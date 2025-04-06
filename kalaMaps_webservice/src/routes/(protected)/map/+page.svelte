<!-- Main Map Interface component -->
<script lang="ts">
    import { onMount, onDestroy } from 'svelte';
    import { page } from '$app/state';
    import { browser } from '$app/environment';
    import { viewStateStore, type ViewState } from '$lib/stores/viewState';
    import { Deck, type Layer, type DeckProps, AmbientLight, DirectionalLight, LightingEffect, MapView } from '@deck.gl/core';
    import { TileLayer } from '@deck.gl/geo-layers';
    import { BitmapLayer, ScatterplotLayer, IconLayer } from '@deck.gl/layers';

    interface PageData {
        user: any;
    }

    export let data: PageData;

    let deckGLContainer: HTMLDivElement;
    let deck: Deck | null = null;
    
    // Default map view settings
    const defaultView = {
        longitude: data.user.longitude || 0,
        latitude: data.user.latitude || 0,
        zoom: data.user.zoom || 2,
        pitch: 0,
        bearing: 0,
        transitionDuration: 0
    };

    // Initialize view state
    let initialViewState = defaultView;

    // Parse URL parameters on client side only to override defaults
    if (browser) {
        const url = new URL(window.location.href);
        initialViewState = {
            longitude: parseFloat(url.searchParams.get('lon') ?? String(defaultView.longitude)),
            latitude: parseFloat(url.searchParams.get('lat') ?? String(defaultView.latitude)),
            zoom: parseFloat(url.searchParams.get('zoom') ?? String(defaultView.zoom)),
            pitch: parseFloat(url.searchParams.get('pitch') ?? String(defaultView.pitch)),
            bearing: parseFloat(url.searchParams.get('bearing') ?? String(defaultView.bearing)),
            transitionDuration: 0
        };
    }
    
    // Initialize store with view state
    $viewStateStore = initialViewState;

    // Lighting setup for 3D effects
    const directionalLight2 = new DirectionalLight({
        color: [0, 255, 255],
        intensity: 1,
        direction: [3, 9, 1]
    });
    const directionalLight = new DirectionalLight({
        color: [255, 255, 255],
        intensity: 1,
        direction: [-3, -9, -1]
    });
    const lightingEffect = new LightingEffect({ directionalLight, directionalLight2 });

    function createLayers() {
        const layers: Layer[] = [];

        // Base OSM Layer
        layers.push(new TileLayer({
            id: 'osmTileLayer',
            data: 'https://c.tile.openstreetmap.org/{z}/{x}/{y}.png',
            maxZoom: 19,
            minZoom: 0,
            tileSize: 256,
            pickable: false,
            refinementStrategy: 'no-overlap',
            renderSubLayers: props => {
                if (!props.tile || !props.tile.bbox || !props.tile.data) {
                    return null;
                }
                const {
                    bbox: { west, south, east, north }
                } = props.tile;

                return new BitmapLayer({
                    id: props.id,
                    image: props.data,
                    bounds: [west, south, east, north],
                    desaturate: 0,
                    transparentColor: [0, 0, 0, 0],
                    tintColor: [255, 255, 255]
                });
            }
        }));

        // Example device marker layer
        const ICON_MAPPING = {
            marker: {x: 0, y: 0, width: 128, height: 128, mask: true, anchorY: 128}
        };

        // Add device markers layer - data will be fetched by DeckGL based on viewport
        layers.push(new IconLayer({
            id: 'device-markers',
            data: [], // DeckGL will handle data fetching based on viewport
            pickable: true,
            iconAtlas: 'https://raw.githubusercontent.com/visgl/deck.gl-data/master/website/icon-atlas.png',
            iconMapping: ICON_MAPPING,
            getIcon: d => 'marker',
            sizeUnits: 'meters',
            sizeScale: 15,
            sizeMinPixels: 30,
            sizeMaxPixels: 75,
            getPosition: d => d.coordinates,
            getSize: d => d.size,
            getColor: d => d.color
        }));

        return layers;
    }

    function onViewStateChange(viewState: ViewState) {
        viewStateStore.set(viewState);
        
        // Update URL with new view state (without page reload)
        if (browser) {
            const url = new URL(window.location.href);
            url.searchParams.set('lon', viewState.longitude.toString());
            url.searchParams.set('lat', viewState.latitude.toString());
            url.searchParams.set('zoom', viewState.zoom.toString());
            url.searchParams.set('pitch', viewState.pitch.toString());
            url.searchParams.set('bearing', viewState.bearing.toString());
            window.history.replaceState({}, '', url.toString());
        }
    }

    function updateDeckSize() {
        if (deck && deckGLContainer) {
            const { width, height } = deckGLContainer.getBoundingClientRect();
            deck.setProps({ width, height });
        }
    }

    onMount(() => {
        if (!deckGLContainer) return;

        const layers = createLayers();

        // Initialize Deck.gl
        deck = new Deck({
            parent: deckGLContainer,
            initialViewState: $viewStateStore,
            controller: { inertia: true, touchRotate: false },
            effects: [lightingEffect],
            layers,
            onViewStateChange: ({ viewState }) => {
                onViewStateChange(viewState as ViewState);
            },
            getTooltip: ({ object }) => {
                if (object && object.coordinates && object.coordinates.length >= 2) {
                    return {
                        text: `Device: ${object.name}\nLocation: (${object.coordinates[1]}, ${object.coordinates[0]})`,
                        style: {
                            backgroundColor: 'rgba(255, 255, 255, 0.9)',
                            fontSize: '12px',
                            color: 'rgb(0, 0, 0)',
                            padding: '5px',
                            borderRadius: '8px'
                        }
                    };
                }
                return null;
            }
        });

        // Handle window resizing
        window.addEventListener('resize', updateDeckSize);
    });

    onDestroy(() => {
        if (browser) {
            window.removeEventListener('resize', updateDeckSize);
            deck?.finalize();
        }
    });

    $: if (deck) {
        deck.setProps({ viewState: $viewStateStore });
    }
</script>

<div class="deck-gl-container" bind:this={deckGLContainer}>
    <!-- Map UI elements can be added here -->
</div>

<style>
    .deck-gl-container {
        width: 100vw;
        height: 100vh;
        position: relative;
    }
</style>