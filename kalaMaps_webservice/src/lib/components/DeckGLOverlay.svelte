<script lang="ts">
    import { onMount, onDestroy, createEventDispatcher, type SvelteComponent } from 'svelte';
    import type maplibregl from 'maplibre-gl';
    import { Deck, type PickingInfo, type LayerProps } from '@deck.gl/core';
    // Layer types that the factory function might create
    import { MVTLayer, TileLayer, type TileLayerProps, H3HexagonLayer } from '@deck.gl/geo-layers';
    // Import specific layer types we need
    import { IconLayer, ScatterplotLayer } from '@deck.gl/layers';
    // Extensions that might be used in configs
    import { MapboxOverlay } from '@deck.gl/mapbox';
    import { DataFilterExtension } from '@deck.gl/extensions';
    import type { Layer } from '@deck.gl/core';

    // --- Props --- 
    // Map instance (REQUIRED)
    export let map: maplibregl.Map | null = null;
    // Layer configurations passed from the parent (REQUIRED)
    export let layerConfigs: any[] = [];

    // --- Internal State ---
    let deckOverlay: MapboxOverlay | null = null;
    let layers: Layer[] = []; // This will hold the generated Deck.GL layers

    const dispatch = createEventDispatcher();

    // --- Reactive Layer Generation --- 
    // This block runs whenever the layerConfigs prop changes
    $: {
        const newLayers = layerConfigs
            // .filter(config => config.visible ?? true) // Visibility should be handled by Deck.gl layer prop
            .map(config => createLayer(config)) // Create layer instances
            .filter((layer): layer is Layer => layer !== null); // Filter out any null results
        
        layers = newLayers;
        
        // Update the Deck overlay if it already exists
        if (deckOverlay) {
            deckOverlay.setProps({ layers: layers });
        }
    }

    // --- Layer Factory Function --- 
    // Creates a Deck.GL layer instance based on a config object
    function createLayer(config: any): Layer | null {
        if (!config || !config.id || !config.type) {
            console.warn('DeckGLOverlay: Invalid layer config provided', config);
            return null;
        }

        // Common props extracted from config, with defaults
        const commonProps = {
            id: config.id,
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
            updateTriggers: config.updateTriggers ?? {},
            depthTest: config.depthTest ?? false, 
        };

        // Ensure data exists for layers that require it
        if (!commonProps.data && (config.type === 'IconLayer' || config.type === 'ScatterplotLayer' || config.type === 'MVTLayer' || config.type === 'H3HexagonLayer')) {
             if (config.visible === true) { // Only warn if layer expected to be visible
                 console.warn(`DeckGLOverlay: Layer '${config.id}' of type '${config.type}' has no data.`);
             }
            return null; 
        }

        switch (config.type) {
            case 'MVTLayer':
                return new MVTLayer(commonProps);

            case 'H3HexagonLayer':
                return new H3HexagonLayer(commonProps);
                
            case 'ScatterplotLayer':
                return new ScatterplotLayer({
                    ...commonProps,
                    // Default accessors if not provided in config.props
                    getPosition: commonProps.getPosition ?? ((d: any) => d.position), 
                    getRadius: commonProps.getRadius ?? ((d: any) => d.size ?? 5), 
                    getFillColor: commonProps.getFillColor ?? ((d: any) => d.color ?? [255, 0, 0, 255]), 
                    radiusMinPixels: commonProps.radiusMinPixels ?? 2,
                    radiusMaxPixels: commonProps.radiusMaxPixels ?? 5,
                });

            case 'IconLayer':
                return new IconLayer({
                    ...commonProps,
                    iconAtlas: commonProps.iconAtlas ?? 'https://raw.githubusercontent.com/visgl/deck.gl-data/master/website/icon-atlas.png', // Default Atlas
                    iconMapping: commonProps.iconMapping ?? { // Default mapping
                        "marker": {"x":0,"y":0,"width":128,"height":128,"mask":true}
                    },
                    // Default accessors if not provided in config.props
                    getPosition: commonProps.getPosition ?? ((d: any) => d.coordinates), 
                    getIcon: commonProps.getIcon ?? ((d: any) => d.icon ?? 'marker'), 
                    getSize: commonProps.getSize ?? ((d: any) => d.size ?? 20), 
                    getColor: commonProps.getColor ?? ((d: any) => d.color ?? [0, 0, 0, 255]), 
                    sizeScale: commonProps.sizeScale ?? 1, // Ensure sizeScale is defined
                    getSize: commonProps.getSize ?? 20, // Ensure getSize returns a number
                });

            // --- Add cases for other layer types here ---
            // case 'TileLayer':
            //     return new TileLayer(commonProps);

            default:
                console.warn(`DeckGLOverlay: Unsupported layer type '${config.type}' for id '${config.id}'`);
                return null;
        }
    }

    // --- Lifecycle --- 
    onMount(() => {
        if (map) {
            deckOverlay = new MapboxOverlay({
                interleaved: true,
                layers: layers, // Initial layers
            });
            map.addControl(deckOverlay);
            // console.log("DeckGLOverlay Mounted and added to map");
        } else {
            console.error('DeckGLOverlay: Map instance not provided on mount.');
        }
    });

    onDestroy(() => {
        // Clean up Deck instance and remove control from map
        if (deckOverlay) {
            map?.removeControl(deckOverlay);
            deckOverlay.finalize(); 
            deckOverlay = null;
            // console.log('DeckGLOverlay destroyed');
        }
    });

</script>

<!-- This component doesn't render any DOM itself --> 