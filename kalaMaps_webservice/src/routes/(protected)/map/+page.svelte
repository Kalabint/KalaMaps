<!-- Main Map Interface component -->
<script lang="ts">
    import { onMount, onDestroy, tick } from 'svelte';
    import { writable } from 'svelte/store';
    import maplibregl from 'maplibre-gl';
    import { viewStateStore } from '$lib/stores/viewState';
    import { updateURL, getInitialViewState } from '$lib/utils/viewStateUrl';
    import { browser } from '$app/environment';
    import { pushState } from '$app/navigation';
    import getSpeedColor from '$lib/utils/colors';
    import type { Expression } from 'maplibre-gl';
    import DeckGLOverlay from '$lib/components/DeckGLOverlay.svelte';
    import DevicePanel from '$lib/components/DevicePanel.svelte';
    import DatePanel from '$lib/components/DatePanel.svelte';
    import type { PickingInfo } from '@deck.gl/core';
    import { createSpeedColorLookup } from '$lib/utils/colorUtils';
    // @ts-ignore - Silencing error as @types/date-fns was not installed
    import { formatISO, isValid, subDays } from 'date-fns';

    interface PageData {
        user: any;
        authorizedDeviceIds?: number[];
    }

    export let data: PageData;

    // Pre-compute colors for different speed ranges
    const speedColors = Array.from({ length: 51 }, (_, i) => {
        const speed = i * 4; // 0, 4, 8, ..., 200
        return getSpeedColor(speed*1.85, 0, 200);
    });

    // Helper to parse hex (#RRGGBB) or rgb (rgb(R, G, B)) color strings
    function parseColorString(colorStr: string): [number, number, number] | null {
        // Try hex first
        let match = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(colorStr);
        if (match) {
            return [parseInt(match[1], 16), parseInt(match[2], 16), parseInt(match[3], 16)];
        }
        
        // Try rgb(R, G, B)
        match = /^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/i.exec(colorStr);
        if (match) {
             const r = parseInt(match[1], 10);
             const g = parseInt(match[2], 10);
             const b = parseInt(match[3], 10);
             if (!isNaN(r) && !isNaN(g) && !isNaN(b)) {
                 return [r, g, b];
             }
        }

        // Optionally handle other formats like rgba() or color names if needed

        return null; // Return null if format is unrecognized
    }

    // Color lookup function - Uses the updated parser
    function getColorForSpeed(speed: number | undefined | null): [number, number, number, number] {
        const defaultColorRgb: [number, number, number, number] = [0, 124, 191, 204];
        if (speed === undefined || speed === null) return defaultColorRgb;
        const index = Math.min(Math.max(0, Math.floor(speed / 4)), 50);
        const colorString = speedColors[index]; // Assuming speedColors holds strings

        if (typeof colorString !== 'string') {
            console.warn('getSpeedColor did not return a string, using default.');
            return defaultColorRgb;
        }

        const rgb = parseColorString(colorString); // Use the updated parser

        if (!rgb) {
            console.warn(`Failed to parse color string: ${colorString}, using default.`);
            return defaultColorRgb;
        }

        return [rgb[0], rgb[1], rgb[2], 204]; // Add alpha (80% opacity)
    }

    // --- Color Setup ---
    const speedColorLookup = createSpeedColorLookup(); // Generate lookup function

    // --- View State Setup ---
    const defaultView = {
        longitude: data.user.longitude || 0,
        latitude: data.user.latitude || 0,
        zoom: data.user.zoom || 2,
        pitch: 0,
        bearing: 0
    };
    let initialViewState = browser ? getInitialViewState(defaultView) : defaultView;
    $viewStateStore = initialViewState;

    // --- Map & Component Instances ---
    let mapContainer: HTMLDivElement;
    let map: maplibregl.Map | null = null;
    let deckOverlayComponent: DeckGLOverlay; 

    // --- Device State ---
    let allDeviceIdsList: number[] = [];
    let allDeviceIdsString: string = '';
    let visibleDeviceIds: Set<number> = new Set();
    let visibleDeviceIdsArray: number[] = []; // Bound to DevicePanel
    $: visibleDeviceIds = new Set(visibleDeviceIdsArray);

    // --- Date State ---
    let t_end: Date = new Date(); 
    let t_start: Date = subDays(t_end, 7); // Bound to DatePanel

    // --- MVT URL State ---
    let baseUrl = ''; 
    let currentMvtUrl = ''; 

    // --- UI State ---
    let showDevicePanel = true; // Bound to DevicePanel
    let showDatePanel = true; // Bound to DatePanel

    // --- Reactive MVT URL Construction ---
    $: {
        if (baseUrl && allDeviceIdsString && isValid(t_start) && isValid(t_end)) {
            const startISO = formatISO(t_start); 
            const endISO = formatISO(t_end);
            const urlTemplate = `${baseUrl}/api/v1/mvt/{z}/{x}/{y}.mvt`;
            currentMvtUrl = `${urlTemplate}?device_ids=${allDeviceIdsString}&t_start=${encodeURIComponent(startISO)}&t_end=${encodeURIComponent(endISO)}`;
        } else {
            currentMvtUrl = '';
        }
    }

    // --- Lifecycle ---
    onMount(async () => {
        // Set base URL
        const protocol = window.location.protocol;
        const host = window.location.host;
        baseUrl = `${protocol}//${host}`;

        // Initialize Device Lists
        allDeviceIdsList = (data.authorizedDeviceIds ?? []).sort((a, b) => a - b);
        allDeviceIdsString = allDeviceIdsList.join(',');
        visibleDeviceIdsArray = [...allDeviceIdsList];

        if (!mapContainer) return;

        // Initialize Map
        map = new maplibregl.Map({
            container: mapContainer,
            style: 'https://tiles.openfreemap.org/styles/liberty',
            center: [initialViewState.longitude, initialViewState.latitude],
            zoom: initialViewState.zoom,
            pitch: initialViewState.pitch,
            bearing: initialViewState.bearing,
            attributionControl: false
        });
        map.addControl(new maplibregl.AttributionControl({ compact: true }));

        map.on('load', () => { console.log('Map loaded'); });

        // Map Move Handler
        map.on('moveend', () => {
            if (!map) return;
            const center = map.getCenter();
            const newViewState = {
                longitude: center.lng,
                latitude: center.lat,
                zoom: map.getZoom(),
                pitch: map.getPitch(),
                bearing: map.getBearing(),
            };
            viewStateStore.set(newViewState);
            if (browser) updateURL(newViewState);
        });
    });

    onDestroy(() => {
        if (map) {
            map.remove();
            map = null;
        }
    });

    // --- DeckGL Event Handlers ---
    function handleFeatureClick(event: CustomEvent<{ feature: any, coordinate: [number, number], layer: any }>) {
        console.log("Feature clicked:", event.detail.feature?.properties);
    }

    // REMOVED Device Panel Handlers (now in DevicePanel.svelte)
    // function selectAllDevices() { ... }
    // function deselectAllDevices() { ... }

    // REMOVED Date Panel Handlers (now in DatePanel.svelte)
    // function setPreset(...) { ... }
    // function shiftRange(...) { ... }
</script>

<div class="page-container">
    <div class="map-container" bind:this={mapContainer}>
        {#if map && currentMvtUrl}
            <DeckGLOverlay
                bind:this={deckOverlayComponent}
                {map}
                mvtDataUrl={currentMvtUrl} 
                visibleDeviceIdsSet={visibleDeviceIds}
                speedColorLookup={getColorForSpeed}
                on:featureClick={handleFeatureClick}
            />
        {:else if map && allDeviceIdsList.length === 0}
             <p class="no-devices-message">No authorized devices found for this user.</p>
        {/if}
    </div>

    <!-- Device Panel -->
    {#if showDevicePanel && allDeviceIdsList.length > 0}
        <DevicePanel 
            bind:showDevicePanel 
            bind:visibleDeviceIdsArray 
            {allDeviceIdsList} 
        />
        {#if !showDevicePanel}
            <button class="open-button device-open-button" on:click={() => showDevicePanel = true} title="Show Devices">☰ Devices</button>
        {/if}
    {/if}

    <!-- Date Panel -->
    <DatePanel 
        bind:showDatePanel
        bind:t_start
        bind:t_end
    />
    {#if !showDatePanel}
        <button class="open-button date-open-button" on:click={() => showDatePanel = true} title="Show Dates">☰ Dates</button>
    {/if}
</div>

<style>
    /* Add style for no-devices message */
    .no-devices-message {
        position: absolute;
        top: 50%;
        left: 50%;
        transform: translate(-50%, -50%);
        background: rgba(255, 255, 255, 0.8);
        padding: 20px;
        border-radius: 5px;
        z-index: 10;
        font-size: 1.2em;
        color: #333;
    }
    
    .page-container {
        position: relative;
        width: 100vw;
        height: 100vh;
    }

    .map-container {
        width: 100%;
        height: 100%;
        position: absolute; /* Ensure it fills the page container */
        top: 0;
        left: 0;
    }

    .side-panel {
        position: absolute;
        /* background: white; */ /* REMOVED - Will be set specifically below */
        border-radius: 4px;
        padding: 10px;
        box-shadow: 0 2px 4px rgba(0,0,0,0.2);
        z-index: 10;
        display: flex;
        flex-direction: column;
        font-size: 14px;
        max-height: calc(100vh - 20px);
    }
    
    .device-panel {
        top: 10px;
        left: 10px;
        width: 200px;
        background: white; /* ADDED specific background */
    }

    .date-panel {
        top: 10px;
        left: 240px; /* Positioned next to device panel */
        width: 260px;
        background: white;
    }

    .device-panel h3 {
        margin-top: 0;
        margin-bottom: 10px;
        font-size: 16px;
        text-align: center;
    }

    .device-controls {
        display: flex;
        justify-content: space-between;
        margin-bottom: 10px;
    }

     .device-controls button {
         padding: 4px 8px;
         font-size: 12px;
     }

    .device-list {
        overflow-y: auto; /* Make list scrollable */
        flex-grow: 1;
        border: 1px solid #ccc;
        padding: 5px;
        background: #fff;
    }

    .device-list label {
        display: block;
        margin-bottom: 4px;
        cursor: pointer;
    }
    .device-list label input {
        margin-right: 5px;
    }

     .device-panel p {
        margin-top: 10px;
        margin-bottom: 0;
        font-size: 12px;
        text-align: center;
     }

    .close-button {
        position: absolute;
        top: 5px;
        right: 5px;
        background: none;
        border: none;
        font-size: 18px;
        cursor: pointer;
        padding: 0;
        line-height: 1;
    }

     .open-button {
        position: absolute;
        top: 10px;
        left: 10px;
        z-index: 10;
        padding: 8px 12px;
        background: rgba(255, 255, 255, 0.9);
        border: 1px solid #ccc;
        border-radius: 4px;
        cursor: pointer;
        font-size: 14px;
    }

    .device-open-button {
        left: 10px;
    }
    .date-open-button {
        left: 130px; /* Positioned next to device open button */
    }

    :global(.maplibregl-canvas) {
        outline: none;
    }

    /* Deck.gl canvas sits on top, ensure base map attribution is styled */
     :global(.maplibregl-ctrl-bottom-right .maplibregl-ctrl) {
         margin: 0 10px 10px 0 !important;
    }

    :global(.maplibregl-ctrl-attrib) {
        background: rgba(255, 255, 255, 0.9) !important;
        padding: 4px 8px !important;
        border-radius: 4px !important;
        font-size: 12px !important;
        color: #404040 !important;
    }

    :global(.maplibregl-ctrl-attrib a) {
        color: #404040 !important;
        text-decoration: none !important;
    }

    :global(.maplibregl-ctrl-attrib a:hover) {
        text-decoration: underline !important;
    }

    /* Optional: Style for Deck.gl tooltip if using picking */
    :global(.deck-tooltip) {
        font-family: Arial, sans-serif;
        font-size: 12px;
        background: rgba(0, 0, 0, 0.8);
        color: white;
        padding: 5px 8px;
        border-radius: 4px;
        pointer-events: none; /* Important */
    }

    .date-inputs {
        display: flex;
        flex-direction: column;
        gap: 10px; /* Increased gap between start/end rows */
        margin-bottom: 15px; /* More space before presets */
    }
    .date-inputs label {
        display: flex;
        align-items: center;
        justify-content: space-between; /* Push label and input apart */
        gap: 8px; /* Space between label and input */
        font-size: 13px;
        font-weight: 500; /* Slightly bolder label */
    }

    .date-presets,
    .date-shifts {
        /* These already use panel-controls which uses space-around */
        margin-bottom: 12px; /* Space between button groups */
        padding-top: 8px; /* Add some space above button groups */
        border-top: 1px solid #eee; /* Separator line */
    }
    
    /* Ensure all buttons in panel controls have consistent look */
    .panel-controls button {
         padding: 5px 8px; /* Slightly more vertical padding */
         font-size: 12px;
         flex-grow: 1; 
         border: 1px solid #ccc;
         background-color: #f0f0f0;
         border-radius: 3px;
         cursor: pointer;
         text-align: center;
         min-width: 40px; /* Ensure minimum size */
     }

    /* Style the DateInput component globally if needed */
    :global(.date-picker-svelte-input) {
        padding: 5px 8px; /* Match button padding */
        border: 1px solid #ccc;
        border-radius: 3px;
        font-size: 13px;
        width: 165px; /* Explicit width for alignment */
        text-align: center;
    }

    :global(.date-picker-svelte-input:disabled) {
        background-color: #eee;
    }

    :global(.date-picker-calendar-container) {
        z-index: 100; /* Ensure calendar is on top */
        /* START: Attempt to force position to the right - REMOVED */
        /* left: 100% !important; */
        /* top: 0 !important; */   
        /* right: auto !important; */
        /* transform: translateX(5px); */
        /* END: Attempt - REMOVED */
    }

    .date-shifts button {
         flex-grow: 0; /* Don't let shift buttons grow too much */
    }
</style>