<script lang="ts">
    import { onMount, onDestroy, createEventDispatcher } from 'svelte';
    import type maplibregl from 'maplibre-gl';
    import { Deck, type PickingInfo } from '@deck.gl/core';
    import { MVTLayer } from '@deck.gl/geo-layers';
    import { MapboxOverlay } from '@deck.gl/mapbox';
    import { DataFilterExtension } from '@deck.gl/extensions';
    import type { Layer } from '@deck.gl/core';

    // --- Props ---
    export let map: maplibregl.Map | null = null;
    export let mvtDataUrl: string = '';
    export let visibleDeviceIdsSet: Set<number> = new Set();
    export let speedColorLookup: ((speed: number) => [number, number, number, number]) | null = null;

    // --- Internal State ---
    let deckOverlay: MapboxOverlay | null = null;
    let layers: Layer[] = [];

    const dispatch = createEventDispatcher();

    // --- Helper Functions ---
    function getSafeSpeedColor(d: any): [number, number, number, number] {
        if (speedColorLookup) {
            return speedColorLookup(d.properties?.speed);
        }
        return [0, 124, 191, 204];
    }

    // --- Layer Definition (Reactive) ---
    $: if (mvtDataUrl) {
        const mvtLayer = new MVTLayer({
            id: 'device-tracks-mvt',
            data: mvtDataUrl,
            binary: true,
            minZoom: 0,
            maxZoom: 22,

            // Point Styling
            pointType: 'circle',
            getFillColor: getSafeSpeedColor,
            getPointRadius: 10,
            pointRadiusMinPixels: 1,
            pointRadiusMaxPixels: 10,
            pointRadiusUnits: 'pixels',

            // Outline Styling
            stroked: true,
            getLineColor: [102, 102, 102, 204],
            getLineWidth: 1,
            lineWidthUnits: 'pixels',
            lineWidthMinPixels: 0.5,
            lineWidthMaxPixels: 1.5,

            // Line Styling

            // Interaction
            pickable: true,
            autoHighlight: true,
            highlightColor: [255, 255, 0, 255],
            onClick: (info: PickingInfo) => {
                if (info.object) {
                     dispatch('featureClick', {
                        feature: info.object,
                        coordinate: info.coordinate,
                        layer: info.layer
                    });
                }
            },

            // --- Filtering ---
            getFilterValue: (d: any) => visibleDeviceIdsSet.has(d.properties.deviceid) ? 1 : 0,
            filterRange: [1, 1],
            extensions: [new DataFilterExtension({ filterSize: 1 })],

            // --- Rendering Options ---
            depthTest: false,

            // --- Performance ---
            updateTriggers: {
                getFillColor: [speedColorLookup],
                getFilterValue: [visibleDeviceIdsSet]
            },
        });
        layers = [mvtLayer];
        if (deckOverlay) {
            deckOverlay.setProps({ layers: layers });
        } else {
             console.log("DeckOverlay not ready yet, layers will be set on mount.");
        }

    } else {
        layers = [];
        if (deckOverlay) {
             deckOverlay.setProps({ layers: layers });
        }
    }

    // --- Lifecycle ---
    onMount(() => {
        if (map) {
            deckOverlay = new MapboxOverlay({
                interleaved: true,
                layers: layers,
            });
            map.addControl(deckOverlay);
            console.log("DeckGLOverlay Mounted and added to map");
        } else {
            console.error('DeckGLOverlay: Map instance not provided on mount.');
        }
    });

    onDestroy(() => {
        deckOverlay?.finalize();
        deckOverlay = null;
        console.log('DeckGLOverlay destroyed');
    });

</script>

<!-- This component doesn't render any DOM itself --> 