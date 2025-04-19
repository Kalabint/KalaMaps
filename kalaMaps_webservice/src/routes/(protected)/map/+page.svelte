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
    import DeckGLOverlay from '$lib/components/DeckGLOverlay.svelte';
    import type { PickingInfo } from '@deck.gl/core';
    import { logger } from '$lib/logger'; // Import logger
    import 'maplibre-gl/dist/maplibre-gl.css';
    // Import from correct new location
    import DevicePanel from '$lib/components/map/DevicePanel.svelte';
    // Import new component
    import DatePanel from '$lib/components/map/DatePanel.svelte';
    import DirectionJoystick from '$lib/components/map/DirectionJoystick.svelte'; // Import the joystick component

    // Date Picker Imports - REMOVE (moved to component)
    import { DateInput } from 'date-picker-svelte';
    import {
        subDays, // Re-add subDays specifically for initial state
        formatISO, // Keep formatISO if used elsewhere (e.g., MVT URL)
        isValid, // Keep isValid if used elsewhere
        subYears // Import subYears
    } from 'date-fns';

    import {
        DataFilterExtension
    } from '@deck.gl/extensions'; // Import needed extension

    // Import the new H3 data store
    import {
        selectedAngle as h3SelectedAngleStore, // Rename on import to avoid conflict
        filteredH3Cells,
        updateMapCenter as updateH3MapCenter,
        isFetchingH3Data
    } from '$lib/stores/h3DataStore';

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
    let allDeviceIdsString: string = '';
    let visibleDeviceIds: Set<number> = new Set();
    let visibleDeviceIdsArray: number[] = [];
    $: visibleDeviceIds = new Set(visibleDeviceIdsArray);

    // --- Date State --- (Keep t_start, t_end here for binding)
    let t_end: Date = new Date();
    let t_start: Date = subYears(t_end, 1); // Default to last 1 year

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

    // --- UI State ---
    let showDevicePanel = true; // Or load from localStorage
    let showDatePanel = true;
    let showH3Layer = false; // State for H3 layer visibility - Set default to false
    let selectedStat: string = 'average_speed'; // NEW: State for selected statistic
    let mvtDensityFactor = 1.0; // State for MVT density factor - Default to 1.0
    let densityRampedUp = false; // Flag to ensure ramp-up happens only once

    // Function to handle the density ramp-up
    function rampUpDensity() {
        if (!densityRampedUp && mvtDensityFactor !== 0.1) {
            mvtDensityFactor = 0.1;
            densityRampedUp = true;
            console.log('Initial viewport loaded, ramping up MVT density to:', mvtDensityFactor);
        }
    }

    const availableStats = [ // NEW: List of selectable stats
        { value: 'average_speed', label: 'Avg Speed (km/h)' },
    ];

    // --- Reactive MVT URL Construction ---
    $: {
        if (baseUrl && allDeviceIdsString && isValid(t_start) && isValid(t_end)) {
            const startISO = formatISO(t_start); // Use ISO 8601 format
            const endISO = formatISO(t_end);
            // Construct the URL template part first
            const urlTemplate = `${baseUrl}/api/v1/mvt/{z}/{x}/{y}.mvt`;
            // Add query parameters
            currentMvtUrl = `${urlTemplate}?device_ids=${allDeviceIdsString}&t_start=${encodeURIComponent(startISO)}&t_end=${encodeURIComponent(endISO)}&density_factor=${mvtDensityFactor}`;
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

    // --- Layer Configurations (NEW) ---
    $: pageLayerConfigs = [
        // MVT Layer Configuration
        {
            id: 'device-tracks-mvt',
            type: 'MVTLayer',
            visible: !!currentMvtUrl, // Only show if URL is provided
            props: { // Layer-specific props
                data: currentMvtUrl,
                binary: true,
                // Point Styling (example, adjust as needed)
                pointType: 'circle', // Can remove if only lines
                getFillColor: [0,0,0,0], // Transparent fill if only lines
                pointRadiusUnits: 'pixels',
                // Line Styling (using device visibility filter)
                getLineColor: (feature: any) => {
                    const deviceId = feature?.properties?.deviceid;
                    if (deviceId !== undefined && visibleDeviceIds.has(deviceId)) {
                        const speed = feature?.properties?.speed;
                        return getColorForSpeed(speed); // Use existing color util
                    }
                    return [0, 0, 0, 0]; // Transparent if not visible
                },
                getLineWidth: (feature: any) => {
                    const deviceId = feature?.properties?.deviceid;
                    return (deviceId !== undefined && visibleDeviceIds.has(deviceId)) ? 3 : 0;
                },
                lineWidthMinPixels: 1,
                 // Filtering Extension
                getFilterValue: (d: any) => visibleDeviceIds.has(d.properties.deviceid) ? 1 : 0,
                filterRange: [1, 1],
                // Ramp up density once initial tiles are loaded
                onViewportLoad: rampUpDensity
            },
            extensions: [new DataFilterExtension({ filterSize: 1 })],
            updateTriggers: { // Triggers for specific accessors
                getLineColor: [visibleDeviceIds, getColorForSpeed],
                getLineWidth: [visibleDeviceIds],
                getFilterValue: [visibleDeviceIds],
                // Add trigger for data prop based on URL change
                data: [currentMvtUrl] 
            },
            pickable: true, // Enable picking for this layer
        },
        // H3 Hexagon Layer Configuration
        {
            id: 'h3-radius-cells',
            type: 'H3HexagonLayer',
            visible: showH3Layer && $filteredH3Cells.length > 0, 
            props: { // Layer-specific props
                data: $filteredH3Cells, 
                getHexagon: (d: { h3Index: string }) => d.h3Index,
                getFillColor: (d: { stats: Record<string, any> }) => {
                    const rawValue = d.stats[selectedStat];

                    if (rawValue === null || rawValue === undefined) {
                        return [128, 128, 128, 100]; // Grey for null/undefined stats
                    }

                    const statsRanges: Record<string, { min: number; max: number }> = {
                        'average_speed': { min: 0, max: 200 },
                        'std_dev_speed': { min: 0, max: 50 },
                        'percentile_75': { min: 0, max: 200 },
                        'num_points': { min: 0, max: 1000 }
                    };
                    const range = statsRanges[selectedStat] || { min: 0, max: 1 }; 
                    const normalizedValue = Math.max(0, Math.min(1, (rawValue - range.min) / (range.max - range.min)));
                    const scaledValue = normalizedValue * 200; // Scale to 0-200 range for getColorForSpeed
                    return getColorForSpeed(scaledValue);
                },
                getLineColor: [0, 0, 0, 50], 
                lineWidthMinPixels: 1,
                stroked: true,
                filled: true,
                extruded: true, // RE-ENABLE extrusion
                elevationScale: 1, // Adjust scale as needed
                getElevation: (d: { stats: Record<string, any> }) => d.stats.num_points ?? 0, // Use num_points for height
            },
            updateTriggers: { // Triggers for specific accessors
                getFillColor: [$filteredH3Cells, selectedStat, getColorForSpeed],
                getElevation: [$filteredH3Cells] // Update elevation when data changes
            },
            pickable: true, // Enable picking for this layer
        }
        // Add more layer configurations here...
    ].filter(config => !!config); // Ensure no null/undefined configs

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

        // Add standard map controls
        map.addControl(new maplibregl.NavigationControl(), 'top-right');
        map.addControl(new maplibregl.ScaleControl({
            maxWidth: 100, // Optional: Max width of the scale control
            unit: 'metric' // Optional: Use metric units
        }), 'bottom-left');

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
            // Fetch initial H3 data is handled by moveend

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
            // fetchCellsInRadius(center.lat, center.lng); // REMOVE THIS LINE
            // Trigger fetch via the store (already debounced), ONLY if H3 layer is visible
            if (showH3Layer) {
                updateH3MapCenter(center.lat, center.lng);
            }
        });
    });

    onDestroy(() => {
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
        {#if map}
            <DeckGLOverlay
                bind:this={deckOverlayComponent}
                {map}
                layerConfigs={pageLayerConfigs} 
                on:featureClick={handleFeatureClick}
            />
        {:else if map && allDeviceIdsList.length === 0}
             <p class="no-devices-message">No authorized devices found for this user.</p>
        {/if}
    </div>

    <!-- Device Panel - Use Component -->
    {#if showDevicePanel && allDeviceIdsList.length > 0}
        <DevicePanel
            {allDeviceIdsList}
            bind:visibleDeviceIdsArray
            on:close={() => showDevicePanel = false}
        />
    {:else if !showDevicePanel && allDeviceIdsList.length > 0}
        <button class="open-button device-open-button" on:click={() => showDevicePanel = true} title="Show Devices">☰ Devices</button>
    {/if}

    <!-- Cache Info Display Removed -->

    <!-- Date Panel - Use Component -->
    {#if showDatePanel}
        <div class="date-panel-wrapper">
            <DatePanel
                bind:t_start
                bind:t_end
                on:close={() => showDatePanel = false}
            />
        </div>
    {:else}
        <button class="open-button date-open-button" on:click={() => showDatePanel = true} title="Show Dates">☰ Dates</button>
    {/if}

    <!-- Direction Filter Panel - Joystick -->
    {#if showH3Layer}
        <DirectionJoystick bind:selectedAngle={$h3SelectedAngleStore} />
    {/if}

    <!-- Layer Toggle Panel -->
    <div class="side-panel layer-toggle-panel">
        <label>
            <input type="checkbox" bind:checked={showH3Layer} /> Show H3 Layer
        </label>
        <!-- MVT Density Slider -->
        <label title="Lower value = more points (higher density)">
            Density Factor: {mvtDensityFactor.toFixed(2)}
            <input type="range" min="0.05" max="1.5" step="0.05" bind:value={mvtDensityFactor} style="width: 100%;"/>
        </label>
        {#if showH3Layer}
            <label>
                H3 Angle Filter: {$h3SelectedAngleStore === null ? 'Off' : $h3SelectedAngleStore + '°'}
            </label>
        {/if}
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
        border-radius: 4px;
        padding: 10px;
        box-shadow: 0 2px 4px rgba(0,0,0,0.2);
        z-index: 10;
        display: flex;
        flex-direction: column;
        font-size: 14px;
        max-height: calc(100vh - 20px);
    }

    .open-button {
        position: absolute;
        top: 10px; /* Revert to original 10px */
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
        right: 50px; /* Position consistently with the open panel wrapper */
        left: auto; /* Override default left positioning from .open-button */
        /* Top position is inherited from .open-button */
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
        margin-bottom: 5px; /* Add margin below checkbox */
        /* Allow label text to wrap */
        flex-wrap: wrap;
    }
    .layer-toggle-panel input[type="checkbox"] {
        margin-right: 6px;
    }
    /* Style the range input */
    .layer-toggle-panel input[type="range"] {
        margin-top: 2px;
        margin-left: 4px;
        cursor: pointer;
    }

    /* Add margins to MapLibre controls to avoid overlap */
    :global(.maplibregl-ctrl-top-right) {
        margin: 10px;
    }
    :global(.maplibregl-ctrl-bottom-left) {
        margin: 10px;
    }
    :global(.maplibregl-ctrl-bottom-right) {
        /* Existing attribution likely needs default margin or adjustment if needed */
        margin: 0 10px 10px 0; /* Example for attribution if it overlaps */
    }

    /* Wrapper for Date Panel positioning */
    .date-panel-wrapper {
        position: absolute;
        top: 10px; /* Align with other top elements */
        right: 50px; /* Adjust this value to move further inward */
        z-index: 11; /* Ensure it's above map controls if needed */
    }
</style>