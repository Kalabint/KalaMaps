<script lang="ts">
    import { onMount, onDestroy, createEventDispatcher, type SvelteComponent } from 'svelte';
    import type maplibregl from 'maplibre-gl';
    import { Deck, type PickingInfo, type LayerProps } from '@deck.gl/core';
    // Re-add H3HexagonLayer import
    import { MVTLayer, TileLayer, type TileLayerProps, H3HexagonLayer } from '@deck.gl/geo-layers';
    // Import other layer types if needed later (e.g., GeoJsonLayer)
    import { MapboxOverlay } from '@deck.gl/mapbox';
    import { DataFilterExtension } from '@deck.gl/extensions';
    import type { Layer } from '@deck.gl/core';
    import { load } from '@loaders.gl/core';
    import { MVTLoader } from '@loaders.gl/mvt';

    // --- Props --- 
    // Map instance
    export let map: maplibregl.Map | null = null;
    // Layer data sources (add more as needed for different layer types)
    export let mvtDataUrl: string = '';
    // Shared properties/accessors used by layers
    export let visibleDeviceIdsSet: Set<number> = new Set();
    export let speedColorLookup: ((speed: number | undefined | null) => [number, number, number, number]) | null = null;
    // Prop to receive H3 cell data with stats
    export let h3CellData: { h3Index: string; num_points: number; average_speed: number | null }[] = []; 
    // Prop to control H3 layer visibility
    export let h3LayerVisible: boolean = true;

    // --- Internal State ---
    let deckOverlay: MapboxOverlay | null = null;
    let layers: Layer[] = []; // This will hold the generated Deck.GL layers

    const dispatch = createEventDispatcher();

    // --- Layer Configurations --- 
    // Define the layers and their properties here. 
    // This array drives the layer creation process.
    $: layerConfigs = [
        {
            // --- MVT Layer Config --- 
            id: 'device-tracks-mvt',
            type: 'mvt',
            visible: !!mvtDataUrl, // Only show if URL is provided
            dataUrl: mvtDataUrl,
            binary: true,
            minZoom: 0, // Consider increasing this later if needed
            maxZoom: 22,
            // Point Styling (using values from your last edit)
            pointType: 'circle',
            getFillColor: (d: any) => speedColorLookup ? speedColorLookup(d.properties?.speed) : [0, 124, 191, 204],
            getPointRadius: (d: any) => typeof d.properties?.radius === 'number' ? d.properties.radius : 15,
            pointRadiusMinPixels: 4,
            pointRadiusMaxPixels: 5,
            pointRadiusUnits: 'pixels',
            // Outline Styling
            stroked: false,
            getLineColor: [0,0,0, 204],
            getLineWidth: (d: any) => typeof d.properties?.lineWidth === 'number' ? d.properties.lineWidth : 1,
            lineWidthUnits: 'pixels',
            lineWidthMinPixels: 0.1,
            lineWidthMaxPixels: 0.5,
            // Interaction
            // Temporarily disable picking for performance testing
            pickable: false, 
            autoHighlight: false, // Also disable highlight if not pickable
            highlightColor: [255, 255, 0, 255], 
            // Filtering
            getFilterValue: (d: any) => visibleDeviceIdsSet.has(d.properties.deviceid) ? 1 : 0,
            filterRange: [1, 1],
            extensions: [new DataFilterExtension({ filterSize: 1 })],
            // Performance
            updateTriggers: {
                getFillColor: [speedColorLookup], // Trigger update if color function changes
                getFilterValue: [visibleDeviceIdsSet] // Trigger update if visible devices change
            },
        },
        // --- H3 Hexagon Layer Configuration ---
        {
            id: 'h3-radius-cells',
            type: 'h3Hexagon',
            // Use prop for visibility, fallback to data length check
            visible: h3LayerVisible && h3CellData.length > 0, 
            // Use the new prop containing objects
            data: h3CellData, 
             // Styling based on stats
            getFillColor: (d: { average_speed: number | null }) => {
                // Use the passed-in speedColorLookup prop
                if (speedColorLookup) {
                    const speedForColor = d.average_speed ?? 0; 
                    // Max speed for color scale set to 120 km/h - apply in lookup call
                    // The lookup prop expects speed, min, max
                    const colorArray = speedColorLookup(speedForColor); // Assumes lookup handles min/max internally or we don't override it here
                    // Ensure the lookup returns a valid array [r, g, b, a?]
                     if (Array.isArray(colorArray) && colorArray.length >= 3) {
                         // Ensure alpha exists, default to 150
                         const alpha = colorArray.length > 3 ? colorArray[3] : 150;
                         return [colorArray[0], colorArray[1], colorArray[2], alpha];
                     }                
                 }
                 return [128, 128, 128, 150]; // Default grey if lookup fails or is null
             },
            getLineColor: [0, 0, 0, 100], 
            lineWidthMinPixels: 1,
            stroked: true,
            // Enable extrusion and set height based on num_points
            extruded: true, 
            elevationScale: 1, // Adjust as needed for visual scaling
            getElevation: (d: { num_points: number }) => d.num_points ?? 0, 
            // Allow clicking on hexagons
            pickable: true, 
            // Performance
            updateTriggers: {
                // Trigger update when data changes
                 data: [h3CellData]
            }
        },
        // --- Add configurations for other layers here --- 
        // Example: A future GeoJSON layer
        // {
        //     id: 'some-geojson-layer',
        //     type: 'geojson',
        //     visible: true, 
        //     data: '/path/to/your/data.geojson',
        //     getFillColor: [255, 0, 0, 150], // Red points
        //     getPointRadius: 5,
        //     pointRadiusUnits: 'pixels'
        // }
    ];

    // --- Layer Factory Function --- 
    // Creates a Deck.GL layer instance based on a config object
    function createLayer(config: any): Layer | null {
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
            extensions: config.extensions ?? [],
            updateTriggers: config.updateTriggers ?? {},
            depthTest: config.depthTest ?? false, // Common rendering option
        };

        switch (config.type) {
            case 'mvt':
                if (!config.dataUrl) return null; // Guard against missing data
                return new MVTLayer({
                    ...commonProps,
                    data: config.dataUrl,
                    binary: config.binary ?? true,
                    minZoom: config.minZoom ?? 0,
                    maxZoom: config.maxZoom ?? 22,
                    pointType: config.pointType,
                    getFillColor: config.getFillColor,
                    getPointRadius: config.getPointRadius,
                    pointRadiusMinPixels: config.pointRadiusMinPixels,
                    pointRadiusMaxPixels: config.pointRadiusMaxPixels,
                    pointRadiusUnits: config.pointRadiusUnits,
                    stroked: config.stroked,
                    getLineColor: config.getLineColor,
                    getLineWidth: config.getLineWidth,
                    lineWidthUnits: config.lineWidthUnits,
                    lineWidthMinPixels: config.lineWidthMinPixels,
                    lineWidthMaxPixels: config.lineWidthMaxPixels,
                    getFilterValue: config.getFilterValue,
                    filterRange: config.filterRange,
                });

            case 'h3Hexagon':
                // Check if the data array exists and has items
                if (!Array.isArray(config.data) || config.data.length === 0) { 
                    return null;
                }
                return new H3HexagonLayer({
                    ...commonProps, 
                    id: config.id, 
                    data: config.data, // Pass the array of objects
                    // Accessor points to the h3Index property
                    getHexagon: (d: { h3Index: string }) => d.h3Index,
                    // Styling props from config (now includes getElevation)
                    getFillColor: config.getFillColor, 
                    getLineColor: config.getLineColor, 
                    lineWidthMinPixels: config.lineWidthMinPixels, 
                    stroked: config.stroked, 
                    extruded: config.extruded, 
                    elevationScale: config.elevationScale,
                    getElevation: config.getElevation,
                });

            default:
                console.warn(`DeckGLOverlay: Unsupported layer type '${config.type}' for id '${config.id}'`);
                return null;
        }
    }

    // --- Reactive Layer Generation --- 
    // This block runs whenever props like mvtDataUrl or visibleDeviceIdsSet change
    $: {
        const newLayers = layerConfigs
            .filter(config => config.visible) // Only include visible layers
            .map(config => createLayer(config)) // Create layer instances
            .filter((layer): layer is Layer => layer !== null); // Filter out any null results
        
        layers = newLayers;
        
        // Update the Deck overlay if it already exists
        if (deckOverlay) {
            deckOverlay.setProps({ layers: layers });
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
            console.log("DeckGLOverlay Mounted and added to map");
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
            console.log('DeckGLOverlay destroyed');
        }
    });

</script>

<!-- This component doesn't render any DOM itself --> 