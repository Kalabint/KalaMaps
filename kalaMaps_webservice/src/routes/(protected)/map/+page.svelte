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
    import type { PickingInfo } from '@deck.gl/core';
    import { logger } from '$lib/logger'; // Import logger
    import 'maplibre-gl/dist/maplibre-gl.css';

    // Date Picker Imports
    import { DateInput } from 'date-picker-svelte';
    // import 'date-picker-svelte/dist/DatePicker.css'; // Moved CSS import to onMount
    // @ts-ignore - Silencing error as @types/date-fns was not installed
    import {
        subDays, subHours, addDays, subWeeks, addWeeks, subMonths, addMonths, 
        formatISO, isValid, differenceInMilliseconds
    } from 'date-fns';

    interface PageData {
        user: any;
        authorizedDeviceIds?: number[]; // Add this field from layout load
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

    // --- Device State ---
    let allDeviceIdsList: number[] = [];
    let allDeviceIdsString: string = ''; // Will be generated from list
    let visibleDeviceIds: Set<number> = new Set();
    let visibleDeviceIdsArray: number[] = [];
    $: visibleDeviceIds = new Set(visibleDeviceIdsArray);

    // --- Date State ---
    let t_end: Date = new Date(); // Initialize end to now
    let t_start: Date = subDays(t_end, 7); // Initialize start to 7 days ago

    // --- MVT URL State ---
    let baseUrl = ''; // Base URL for API calls
    let currentMvtUrl = ''; // The final URL passed to Deck

    // --- State for H3 Cells fetched from /cells_in_radius --- 
    let h3CellsWithStats: { 
        h3Index: string; 
        bins: Record<string, { num_points: number; average_speed: number | null }> 
    }[] = [];
    let isFetchingCells = false;
    let lastFetchedLat: number | null = null;
    let lastFetchedLon: number | null = null;
    const FETCH_RADIUS_KM = 10; // Radius around center to fetch cells for
    const H3_RESOLUTION = 11; // Resolution to fetch/display
    const FETCH_THRESHOLD_KM = FETCH_RADIUS_KM / 3; // Re-fetch if map center moves more than this distance (X/3)

    // --- State for Direction Filtering ---
    const DIRECTION_BINS = {
        'All': null, // Special value for no filter
        'N'    : '0-90',   // Example mapping, adjust based on your needs
        'NE'   : '45-135',
        'E'    : '90-180',
        'SE'   : '135-225',
        'S'    : '180-270',
        'SW'   : '225-315',
        'W'    : '270-360',
        'NW'   : '315-45'
    };
    let selectedDirectionKey: keyof typeof DIRECTION_BINS = 'All';

    // --- UI State ---
    let showDevicePanel = true; // Or load from localStorage
    let showDatePanel = true;
    let showH3Layer = false; // State for H3 layer visibility - Set default to false

    // --- Reactive MVT URL Construction ---
    $: {
        if (baseUrl && allDeviceIdsString && isValid(t_start) && isValid(t_end)) {
            const startISO = formatISO(t_start); // Use ISO 8601 format
            const endISO = formatISO(t_end);
            // Construct the URL template part first
            const urlTemplate = `${baseUrl}/api/v1/mvt/{z}/{x}/{y}.mvt`;
            // Add query parameters
            currentMvtUrl = `${urlTemplate}?device_ids=${allDeviceIdsString}&t_start=${encodeURIComponent(startISO)}&t_end=${encodeURIComponent(endISO)}`;
            // console.log('MVT URL Updated:', currentMvtUrl); // Debug log
        } else {
            currentMvtUrl = ''; // Clear URL if dependencies are missing
        }
    }

    // Log cache size whenever it changes
    $: {
        if (browser) { // Only log in the browser
            console.log(`H3 Cache Size: ${h3CellsWithStats.length}`);
        }
    }

    // --- Reactive Filtering for DeckGL ---
    // This filters the cached data based on the selected direction 
    // and transforms it into the flat structure expected by DeckGLOverlay
    $: filteredH3Data = h3CellsWithStats.map(cellData => {
        const selectedBinName = DIRECTION_BINS[selectedDirectionKey];
        let binStats = null;

        if (selectedBinName === null) {
            // 'All' selected - try to get the '0-360' bin if it exists
            binStats = cellData.bins['0-360']; 
        } else {
            // Specific direction selected
            binStats = cellData.bins[selectedBinName];
        }

        // If the selected bin (or '0-360' for 'All') exists for this cell, include it
        if (binStats) {
            return {
                h3Index: cellData.h3Index,
                num_points: binStats.num_points ?? 0,
                average_speed: binStats.average_speed // Pass null if null
            };
        }

        return null; // Exclude cell if the selected bin doesn't exist

    }).filter(item => item !== null) as { h3Index: string; num_points: number; average_speed: number | null }[]; // Filter out nulls and assert type

    // Component instance (optional, if needed for direct interaction)
    let deckOverlayComponent: DeckGLOverlay;

    onMount(async () => {
        // Dynamically import CSS on client side - REMOVED
        // await import('date-picker-svelte/dist/DatePicker.css');

        // Set base URL (needed for reactive URL construction)
        const protocol = window.location.protocol;
        const host = window.location.host;
        baseUrl = `${protocol}//${host}`;

        // --- Initialize Device Lists from Server Data ---
        // Use optional chaining and provide a default empty array
        allDeviceIdsList = (data.authorizedDeviceIds ?? []).sort((a, b) => a - b);
        allDeviceIdsString = allDeviceIdsList.join(','); // Generate string from list
        visibleDeviceIdsArray = [...allDeviceIdsList]; // Initialize visible to all
        
        console.log("Initialized device IDs:", allDeviceIdsList);
        console.log("Device IDs string:", allDeviceIdsString);

        if (!mapContainer) return;

        // --- 1. Initialize MapLibre Base Map ---
        map = new maplibregl.Map({
            container: mapContainer,
            style: 'https://tiles.openfreemap.org/styles/liberty',
            center: [initialViewState.longitude, initialViewState.latitude],
            zoom: initialViewState.zoom,
            pitch: initialViewState.pitch,
            bearing: initialViewState.bearing,
            attributionControl: false // We'll add it manually
        });

        
        map.addControl(new maplibregl.AttributionControl({ compact: false }), 'bottom-right');
        // --- 2. Setup MVT Data Source URL ---
        // The actual device_ids string will be passed as a prop

        // --- 3. Initialize DeckGLOverlay Component ---
        // The component will add itself to the map via its own onMount
        // We bind the component instance and pass props

        map.on('load', () => {
            // Ensure map is loaded before DeckGLOverlay tries to add itself
            // Though DeckGLOverlay waits for map prop, let's be safe
            console.log('Map loaded, DeckGLOverlay should initialize now.');
            // Fetch initial H3 data based on starting view
            // Call the new function for initial load
            fetchCellsInRadius(initialViewState.latitude, initialViewState.longitude);

            // Force resize after a short delay
            setTimeout(() => map?.resize(), 100);
        });

        // --- 4. Sync View State (MapLibre -> Store/URL) ---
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
            if (browser) {
                updateURL(newViewState);
            }
            // Fetch H3 cells for the new center (will check threshold internally)
            // TODO: Debounce this call!
            fetchCellsInRadius(center.lat, center.lng);
        });
    });

    onDestroy(() => {
        // --- 5. Cleanup ---
        // DeckGLOverlay handles its own cleanup in its onDestroy
        if (map) {
            map.remove();
            map = null;
        }
    });

    // --- Event Handlers ---
    function handleFeatureClick(event: CustomEvent<{ feature: any, coordinate: [number, number], layer: any }>) {
        console.log("Feature clicked:", event.detail.feature?.properties);
        // Could display info popup here
    }

    function selectAllDevices() {
        visibleDeviceIdsArray = [...allDeviceIdsList];
    }

    function deselectAllDevices() {
        visibleDeviceIdsArray = [];
    }

    // --- Date Panel Handlers ---
    // Presets
    function setPreset(unit: 'hours' | 'days', amount: number) {
        const now = new Date();
        t_end = now;
        if (unit === 'hours') {
            t_start = subHours(now, amount);
        } else { // days
            t_start = subDays(now, amount);
        }
    }
    // Shifting (entire range)
    function shiftRange(amount: number, unit: 'day' | 'week' | 'month') {
        if (!isValid(t_start) || !isValid(t_end)) return;
        if (unit === 'day') {
            t_start = addDays(t_start, amount);
            t_end = addDays(t_end, amount);
        } else if (unit === 'week') {
            t_start = addWeeks(t_start, amount);
            t_end = addWeeks(t_end, amount);
        } else { // month
            t_start = addMonths(t_start, amount);
            t_end = addMonths(t_end, amount);
        }
    }

    // --- Fetch H3 Cells from /cells_in_radius ---
    async function fetchCellsInRadius(lat: number, lon: number) {
        if (isFetchingCells) return; // Prevent concurrent requests

        // Check if map center has moved enough
        if (lastFetchedLat !== null && lastFetchedLon !== null) {
            const distanceMoved = haversine(lastFetchedLat, lastFetchedLon, lat, lon);
            if (distanceMoved < FETCH_THRESHOLD_KM) {
                // logger.debug('Map center hasn\'t moved enough, skipping fetch.', { distanceMoved, threshold: FETCH_THRESHOLD_KM });
                return; // Not moved enough, don't fetch
            }
        }

        isFetchingCells = true;
        logger.debug('Fetching H3 cells with stats for radius', { lat, lon, radius: FETCH_RADIUS_KM, res: H3_RESOLUTION });

        try {
            const apiUrl = `/api/cells_in_radius?lat=${lat}&lon=${lon}&radius_km=${FETCH_RADIUS_KM}&resolution=${H3_RESOLUTION}`;
            const response = await fetch(apiUrl);

            if (!response.ok) {
                logger.error(`Error fetching H3 cells: ${response.status} ${response.statusText}`, { url: apiUrl });
                return; // Don't clear cache on error
            }

            const result = await response.json();
            // Check the new response structure (result.cells is array of {h3Index, bins})
            if (result && Array.isArray(result.cells)) { 
                // Merge new data with existing data, updating bins for each h3Index
                const existingCellsMap = new Map(h3CellsWithStats.map(cell => [cell.h3Index, cell]));
                
                result.cells.forEach((newCellData: { h3Index: string; bins: Record<string, { num_points: number; average_speed: number | null }> }) => {
                    if (existingCellsMap.has(newCellData.h3Index)) {
                        // Merge bins if h3Index exists
                        const existingCell = existingCellsMap.get(newCellData.h3Index)!;
                        // Overwrite existing bins with new data for those bins
                        existingCell.bins = { ...existingCell.bins, ...newCellData.bins }; 
                    } else {
                        // Add new h3Index with its bins
                        existingCellsMap.set(newCellData.h3Index, newCellData);
                    }
                });

                // Convert the map back to an array for the state
                h3CellsWithStats = Array.from(existingCellsMap.values());

                lastFetchedLat = lat; 
                lastFetchedLon = lon;
                logger.debug('Successfully fetched and merged H3 cells with stats', { fetchedCount: result.count, totalCount: h3CellsWithStats.length });
            } else {
                logger.warn('Received invalid data structure from /cells_in_radius', { result });
            }

        } catch (error: any) {
            logger.error('Error during fetchCellsInRadius', { message: error.message });
        } finally {
            isFetchingCells = false;
        }
    }

    // --- Haversine distance function (needed for threshold check) ---
    function haversine(lat1: number, lon1: number, lat2: number, lon2: number): number {
        const toRadians = (degrees: number): number => degrees * (Math.PI / 180);

        const R = 6371; // Radius of Earth in kilometers
        const dLat = toRadians(lat2 - lat1);
        const dLon = toRadians(lon2 - lon1);
        lat1 = toRadians(lat1);
        lat2 = toRadians(lat2);

        const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
                Math.sin(dLon / 2) * Math.sin(dLon / 2) * Math.cos(lat1) * Math.cos(lat2);
        const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
        return R * c;
    }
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
                h3CellData={filteredH3Data}
                h3LayerVisible={showH3Layer}
                on:featureClick={handleFeatureClick}
            />
        {:else if map && allDeviceIdsList.length === 0}
             <p class="no-devices-message">No authorized devices found for this user.</p>
        {/if}
    </div>

    <!-- Device Panel -->
    {#if showDevicePanel && allDeviceIdsList.length > 0}
    <div class="side-panel device-panel">
        <button class="close-button" on:click={() => showDevicePanel = false} title="Close Devices">×</button>
        <h3>Devices</h3>
        <div class="panel-controls device-controls">
             <button on:click={selectAllDevices}>All</button>
             <button on:click={deselectAllDevices}>None</button>
        </div>
        <div class="panel-list device-list">
            {#each allDeviceIdsList as deviceId (deviceId)}
                <label>
                    <input type="checkbox" bind:group={visibleDeviceIdsArray} value={deviceId}/>
                    Device {deviceId}
                </label>
            {/each}
        </div>
        <p>Visible: {visibleDeviceIdsArray.length} / {allDeviceIdsList.length}</p>
    </div>
    {:else if !showDevicePanel && allDeviceIdsList.length > 0}
        <button class="open-button device-open-button" on:click={() => showDevicePanel = true} title="Show Devices">☰ Devices</button>
    {/if}

    <!-- Cache Info Display Removed -->

    <!-- Date Panel -->
    {#if showDatePanel}
    <div class="side-panel date-panel">
         <button class="close-button" on:click={() => showDatePanel = false} title="Close Dates">×</button>
         <h3>Date Range</h3>
         <div class="date-inputs">
            <label> Start:
                <DateInput 
                    bind:value={t_start} 
                    timePrecision="minute" 
                    format="yyyy-MM-dd HH:mm"
                    placeholder="Start date/time"
                    dynamicPositioning={false}
                />
            </label>
             <label class="s-F5_cX5aYFx-p"> End:
                <DateInput 
                    bind:value={t_end} 
                    timePrecision="minute" 
                    format="yyyy-MM-dd HH:mm"
                    placeholder="End date/time"
                    dynamicPositioning={false}
                />
            </label>
         </div>
         <div class="panel-controls date-presets">
             <button on:click={() => setPreset('hours', 24)}>24h</button>
             <button on:click={() => setPreset('days', 3)}>3d</button>
             <button on:click={() => setPreset('days', 7)}>7d</button>
         </div>
         <div class="panel-controls date-shifts">
             <button on:click={() => shiftRange(-1, 'day')} title="Shift Back 1 Day">&#x2190; D</button>
             <button on:click={() => shiftRange(1, 'day')} title="Shift Forward 1 Day">D &#x2192;</button>
             <button on:click={() => shiftRange(-1, 'week')} title="Shift Back 1 Week">&#x2190; W</button>
             <button on:click={() => shiftRange(1, 'week')} title="Shift Forward 1 Week">W &#x2192;</button>
             <button on:click={() => shiftRange(-1, 'month')} title="Shift Back 1 Month">&#x2190; M</button>
             <button on:click={() => shiftRange(1, 'month')} title="Shift Forward 1 Month">M &#x2192;</button>
         </div>
    </div>
    {:else}
         <button class="open-button date-open-button" on:click={() => showDatePanel = true} title="Show Dates">☰ Dates</button>
    {/if}

    <!-- Direction Filter Panel - Conditionally render based on H3 layer visibility -->
    {#if showH3Layer}
        <div class="side-panel direction-panel">
            <h4>Direction Filter</h4>
            <div class="direction-buttons">
                {#each Object.entries(DIRECTION_BINS) as [key, binValue] (key)}
                    <button 
                        class:selected={selectedDirectionKey === key}
                        on:click={() => selectedDirectionKey = key as keyof typeof DIRECTION_BINS}
                        data-direction-key={key}
                    >
                        {key}
                    </button>
                {/each}
            </div>
        </div>
    {/if}

    <!-- Layer Toggle Panel - Moved outside map-container -->
    <div class="side-panel layer-toggle-panel">
        <label>
            <input type="checkbox" bind:checked={showH3Layer} /> Show H3 Layer
        </label>
    </div>

</div>

<style>
    /* Add global reset for body margin/padding */
    :global(body) {
        margin: 0;
        padding: 0;
    }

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
        right: 10px; 
        width: 260px;
        background: white; /* ADDED specific background */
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
        right: 10px; /* Position on the right */
        left: auto; /* Override default left positioning from .open-button */
    }

    :global(.maplibregl-canvas) {
        outline: none;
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
        /* START: Attempt to force position to the right */
        left: 100% !important; /* Position left edge at 100% of parent's width */
        top: 0 !important;    /* Align top edge with parent's top */
        right: auto !important; /* Ensure left positioning takes precedence */
        transform: translateX(5px); /* Add small gap */
        /* END: Attempt */
    }

    .date-shifts button {
         flex-grow: 0; /* Don't let shift buttons grow too much */
    }

    /* Styling for Direction Panel */
    .direction-panel {
        position: absolute;
        bottom: 10px; /* Increased bottom margin */
        left: 50%; /* Center horizontally */
        transform: translateX(-50%); /* Adjust for centering */
        width: auto; /* Adjust width based on content */
        max-width: 90%;
        background: rgba(255, 255, 255, 0.85);
        padding: 5px 10px;
        border-radius: 4px;
        box-shadow: 0 1px 3px rgba(0,0,0,0.2);
        z-index: 10; 
        font-size: 12px;
        color: #333;
        flex-direction: column; /* Stack title and buttons */
        align-items: center;
    }
    .direction-panel h4 {
        margin: 0 0 5px 0;
        font-size: 13px;
        font-weight: 600;
    }
    .direction-buttons {
        display: grid;
        grid-template-areas:
            "nw n ne"
            "w all e"  /* <-- 'all' is defined for the center cell */
            "sw s se";
        gap: 4px;
    }
    .direction-buttons button {
        padding: 3px 6px;
        font-size: 11px;
        border: 1px solid #ccc;
        background-color: #f0f0f0;
        border-radius: 3px;
        cursor: pointer;
        text-align: center;
        min-width: 35px;
    }

    /* Assign grid areas based on data attribute */
    :global(.direction-buttons button[data-direction-key="NW"]) { grid-area: nw; }
    :global(.direction-buttons button[data-direction-key="N"])   { grid-area: n; }
    :global(.direction-buttons button[data-direction-key="NE"])  { grid-area: ne; }
    :global(.direction-buttons button[data-direction-key="W"])   { grid-area: w; }
    :global(.direction-buttons button[data-direction-key="ALL"])  { grid-area: all; }
    :global(.direction-buttons button[data-direction-key="E"])   { grid-area: e; }
    :global(.direction-buttons button[data-direction-key="SE"])   { grid-area: se; }
    :global(.direction-buttons button[data-direction-key="S"])    { grid-area: s; }
    :global(.direction-buttons button[data-direction-key="SW"])   { grid-area: sw; }

    .direction-buttons button.selected {
        background-color: #a0c0e0; /* Highlight selected */
        border-color: #5080b0;
        font-weight: bold;
    }

    /* Styling for Layer Toggle Panel */
    .layer-toggle-panel {
        position: absolute;
        bottom: 10px; /* Position near the bottom */
        left: 225px; /* Position to the right of the device panel (200px + margin) */
        width: auto;
        background: rgba(255, 255, 255, 0.85);
        padding: 8px 12px;
        border-radius: 4px;
        box-shadow: 0 1px 3px rgba(0,0,0,0.2);
        z-index: 10; 
    }
    .layer-toggle-panel label {
        display: flex;
        align-items: center;
        font-size: 13px;
        color: #333;
        cursor: pointer;
    }
    .layer-toggle-panel input {
        margin-right: 6px;
    }
</style>