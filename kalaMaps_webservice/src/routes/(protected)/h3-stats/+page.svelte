<!-- Main Map Interface component -->
<script lang="ts">
    import { onMount, onDestroy } from 'svelte';
    import { get } from 'svelte/store';
    import maplibregl from 'maplibre-gl';
    import type { LngLatBounds } from 'maplibre-gl';
    // Use maplibregl.LngLatBounds at runtime, LngLatBounds is only for typing
    import { viewStateStore } from '$lib/stores/viewState';
    import { updateURL, getInitialViewState } from '$lib/utils/viewStateUrl';
    import { browser } from '$app/environment';
    import DeckGLOverlay from '$lib/components/map/DeckGLOverlay.svelte';
    import { logger } from '$lib/logger';
    import 'maplibre-gl/dist/maplibre-gl.css';
    

    // Import d3-ease for map transitions
    import { easeCubicInOut } from 'd3-ease';

    // Removed DataFilterExtension import (assuming not needed for H3 layer only)

    // Import H3 data store functions
    import {
        selectedAngle as h3SelectedAngleStore,
        filteredH3Cells,
        updateDataForView,
        isFetchingH3Data,
        selectedDataResolution
    } from '$lib/stores/h3DataStore';

    interface PageData {
        user: any;
        // authorizedDeviceIds removed (not used)
    }

    export let data: PageData;

    // Removed color pre-computation and helper functions (assuming handled in store or not needed for H3 color scale)

    // Default view settings
    const defaultView = {
        longitude: data.user.longitude || 0,
        latitude: data.user.latitude || 0,
        zoom: data.user.zoom || 2,
        pitch: 0,
        bearing: 0
    };

    let initialViewState = browser ? getInitialViewState(defaultView) : defaultView;
    $viewStateStore = initialViewState;

    let mapContainer: HTMLDivElement;
    let map: maplibregl.Map | null = null;
    let deckOverlayComponent: DeckGLOverlay;

    // --- UI State ---
    let showH3Layer = true; // Default H3 layer to visible on this page
    let selectedStat: string = 'average_speed'; // State for selected statistic

    const availableStats = [ // List of selectable stats
        { value: 'average_speed', label: 'Avg Speed (km/h)' },
        { value: 'num_points', label: 'Point Count' }
    ];

    // Define available resolutions for the dropdown
    const availableResolutions = [3, 5, 6, 8, 9, 10, 11, 13];

    // *** Reactive Layer Configurations (H3 Only) ***
    $: deckLayerConfigs = [
        // --- H3 Hexagon Layer --- 
        {
            id: 'h3-radius-cells',
            type: 'H3HexagonLayer',
            visible: showH3Layer,
            props: { 
                data: $filteredH3Cells, 
                getHexagon: (d: { h3Index: string }) => d.h3Index,
                getFillColor: (d: { stats: Record<string, any> }) => {
                    const rawValue = d.stats[selectedStat];
                    if (rawValue === null || rawValue === undefined) return [128, 128, 128, 100];
                    
                    const statsRanges: Record<string, { min: number; max: number }> = {
                        'average_speed': { min: 0, max: 100 },
                        'num_points': { min: 0, max: 1000 }
                    };
                    
                    const range = statsRanges[selectedStat] || { min: 0, max: 1 }; 
                    const normalizedValue = Math.max(0, Math.min(1, (rawValue - range.min) / (range.max - range.min)));
                    
                    const r = Math.round(255 * normalizedValue);
                    const g = Math.round(255 * (1 - normalizedValue));
                    return [r, g, 0, 180];
                },
                getLineColor: [0, 0, 0, 50], 
                lineWidthMinPixels: 1,
                stroked: true,
                filled: true,
                extruded: true,
                elevationScale: 1,
                getElevation: (d: { stats: Record<string, any> }) => d.stats.num_points ?? 0,
            },
            updateTriggers: { 
                getFillColor: [$filteredH3Cells, selectedStat],
                getElevation: [$filteredH3Cells]
            },
            pickable: true,
        }
    ].filter(config => config !== null);

    // *** Reactive Statement to Sync Store -> Map View ***
    $: if (browser && map && $viewStateStore) {
        const mapCenter = map.getCenter();
        const currentZoom = map.getZoom();
        const currentPitch = map.getPitch();
        const currentBearing = map.getBearing();
        const storeState = $viewStateStore;

        const needsSync = 
            Math.abs(mapCenter.lng - storeState.longitude) > 0.00001 ||
            Math.abs(mapCenter.lat - storeState.latitude) > 0.00001 ||
            Math.abs(currentZoom - storeState.zoom) > 0.01 ||
            Math.abs(currentPitch - storeState.pitch) > 0.1 ||
            Math.abs(currentBearing - storeState.bearing) > 0.1;

        if (needsSync) {
            // console.log("H3 Map Sync: View store changed, flying map."); // Optional logging

            const flyToOptions: any = {
                center: [storeState.longitude, storeState.latitude],
                bearing: storeState.bearing,
                zoom: storeState.zoom,
                pitch: storeState.pitch,
                duration: 800, 
                easing: (t: number) => easeCubicInOut(t),
            };
            
            map.flyTo(flyToOptions);
        }
    }

    // Removed baseUrl definition (not used)

    // onMount: Initialize stores and map
    onMount(() => {
        console.log("H3 Stats Page Mounted");

        if (!mapContainer) return;

        // --- 1. Initialize MapLibre Base Map ---
        map = new maplibregl.Map({
            container: mapContainer,
            style: 'https://tiles.openfreemap.org/styles/liberty',
            center: [initialViewState.longitude, initialViewState.latitude],
            zoom: initialViewState.zoom,
            pitch: initialViewState.pitch,
            bearing: initialViewState.bearing,
            attributionControl: false
        });

        // Add standard map controls
        map.addControl(new maplibregl.NavigationControl(), 'top-right');
        map.addControl(new maplibregl.ScaleControl({
            maxWidth: 100,
            unit: 'metric'
        }), 'bottom-left');
        map.addControl(new maplibregl.AttributionControl({ compact: false }), 'bottom-right');

        // --- 3. Initialize DeckGLOverlay Component ---
        // (DeckGLOverlay handles its own setup)

        map.on('load', () => {
            console.log('H3 Map loaded');
            if (map) {
                 const initialBounds = map.getBounds();
                 if (initialBounds) {
                     updateDataForView(initialBounds);
                 }
            }
            setTimeout(() => map?.resize(), 100);
        });

        // --- 4. Sync View State (MapLibre -> Store/URL & Trigger Fetch) ---
        map.on('moveend', () => {
            if (!map) return;
            
            // Update viewState store and URL
            const center = map.getCenter();
            const currentZoom = map.getZoom(); // Get current zoom
            const newViewState = {
                longitude: center.lng,
                latitude: center.lat,
                zoom: currentZoom, // Use currentZoom
                pitch: map.getPitch(),
                bearing: map.getBearing(),
            };
            viewStateStore.set(newViewState);
            if (browser) {
                updateURL(newViewState);
            }

            // Trigger H3 data fetch based only on new bounds
            const currentBounds = map.getBounds();
            if (currentBounds) { 
                updateDataForView(currentBounds);
            }
        });
    });

    // Reactive statement to trigger fetch when dropdown changes
    $: if (browser && $selectedDataResolution && map) {
        console.log(`Resolution changed to: ${$selectedDataResolution}, triggering update.`);
        const currentBounds = map.getBounds();
        if (currentBounds) {
            updateDataForView(currentBounds); 
        }
    }

    onDestroy(() => {
        if (map) {
            map.remove();
            map = null;
        }
    });

    // --- Event Handlers ---
    function handleFeatureClick(event: CustomEvent<{ feature: any, coordinate: [number, number], layer: any }>) {
        console.log("H3 Feature clicked:", event.detail.feature?.properties, event.detail.feature);
    }

    // Log visible cell count whenever it changes
    $: {
        if (browser) {
            // console.log(`Visible H3 Cells Count: ${$filteredH3Cells.length}`); // Optional logging
        }
    }

</script>

<div class="page-container">
    <div class="map-container" bind:this={mapContainer}>
        {#if map}
            <DeckGLOverlay
                bind:this={deckOverlayComponent}
                {map}
                layerConfigs={deckLayerConfigs} 
                on:featureClick={handleFeatureClick}
            />
        {/if}
    </div>

    <!-- H3 Control Panel -->
    <div class="control-panel h3-controls">
        <h3 class="panel-title">H3 Controls</h3>
        <label class="control-item">
            <input type="checkbox" bind:checked={showH3Layer} /> Show H3 Layer
        </label>
        
        {#if showH3Layer}
            <div class="control-item">
                 <label for="h3-stat-select">Statistic:</label>
                 <select id="h3-stat-select" bind:value={selectedStat} class="stat-select">
                     {#each availableStats as stat}
                         <option value={stat.value}>{stat.label}</option>
                     {/each}
                 </select>
             </div>

            <div class="control-item">
                <label for="h3-resolution-select">Resolution:</label>
                <select id="h3-resolution-select" bind:value={$selectedDataResolution} class="stat-select">
                    {#each availableResolutions as res}
                        <option value={res}>Level {res}</option>
                    {/each}
                </select>
            </div>

            {#if $isFetchingH3Data}
                <p class="status-text">Loading H3 data...</p>
            {/if}
            <p class="status-text">Visible H3 Cells: {$filteredH3Cells.length}</p>
        {/if}
    </div>

</div>

<style>
    :global(body) {
        margin: 0;
        padding: 0;
    }
    
    .page-container {
        width: 100%;
        overflow: hidden;
        position: absolute;
        top: 0;
        bottom: 0;
        left: 0;
        right: 0;
    }

    .map-container {
        width: 100%;
        position: absolute;
        left: 0;
        top: 0px;
        height: 100%;
    }

    .control-panel {
        position: absolute;
        top: 10px;
        left: 10px;
        background: rgba(30, 30, 30, 0.85);
        color: #eee;
        padding: 10px 15px;
        border-radius: 6px;
        box-shadow: 0 2px 5px rgba(0,0,0,0.3);
        z-index: 10; 
        max-width: 250px;
        font-family: sans-serif;
        font-size: 14px;
    }

    .panel-title {
        margin-top: 0;
        margin-bottom: 10px;
        font-size: 1.1em;
        font-weight: bold;
        border-bottom: 1px solid #555;
        padding-bottom: 5px;
    }

    .control-item {
        display: block;
        margin-bottom: 8px;
    }

    .control-item label {
        display: flex; 
        align-items: center; 
        cursor: pointer;
    }
    
    .control-item input[type="checkbox"] {
        margin-right: 8px;
        accent-color: #4a90e2;
    }

    .control-item select.stat-select {
        width: 100%;
        padding: 5px;
        margin-top: 3px;
        background-color: #333;
        color: #eee;
        border: 1px solid #555;
        border-radius: 4px;
    }

    .status-text {
        font-size: 0.9em;
        color: #aaa;
        margin-top: 5px;
    }

    :global(.maplibregl-canvas) {
        outline: none;
    }

    :global(.deck-tooltip) {
        font-family: Arial, sans-serif;
        font-size: 12px;
        background: rgba(0, 0, 0, 0.8);
        color: white;
        padding: 5px 8px;
        border-radius: 4px;
        pointer-events: none;
    }

</style>