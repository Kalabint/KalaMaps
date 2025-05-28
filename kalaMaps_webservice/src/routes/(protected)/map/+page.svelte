<!-- Main Map Interface component -->
<script lang="ts">
    import { onMount, onDestroy, tick } from 'svelte';
    import { writable, get } from 'svelte/store';
    import maplibregl from 'maplibre-gl';
    import { viewStateStore } from '$lib/stores/viewState';
    import { updateURL, getInitialViewState } from '$lib/utils/viewStateUrl';
    import { browser } from '$app/environment';
    import { pushState } from '$app/navigation';
    import getSpeedColor from '$lib/utils/colors';
    import DeckGLOverlay from '$lib/components/DeckGLOverlay.svelte';
    import type { PickingInfo } from '@deck.gl/core';
    import { logger } from '$lib/logger';
    import 'maplibre-gl/dist/maplibre-gl.css';
    // Import from correct new location
    import DevicePanel from '$lib/components/map/DevicePanel.svelte';
    // Import new component
    import DatePanel from '$lib/components/map/DatePanel.svelte';
    import DirectionJoystick from '$lib/components/map/DirectionJoystick.svelte';

    // Date Picker Imports - REMOVE (moved to component)
    import { DateInput } from 'date-picker-svelte';
    import {
        subDays, // Re-add subDays specifically for initial state
        formatISO, // Keep formatISO if used elsewhere (e.g., MVT URL)
        isValid, // Keep isValid if used elsewhere
        subYears // Import subYears
    } from 'date-fns';

    // Import d3-ease for map transitions
    import { easeCubicInOut } from 'd3-ease';

    import {
        DataFilterExtension
    } from '@deck.gl/extensions'; // Import needed extension

    // *** Live Data Imports ***
    import { 
        LiveData, 
        scatterplot_data, 
        iconLayer_data, 
        deviceData, 
        followDevice, // Import the store itself
        selectedDeviceIDs
    } from '$lib/stores/shared';
    import { processData } from '$lib/utils/live/dataProcessing';

    // Define structure matching the layout load return
    interface FrontendDevice {
        id: number;
        name: string;
        disabled: boolean;
    }

    // Assume this type matches the structure of objects in the deviceData store
    interface DeviceStoreEntry {
        id: number;
        deviceId: number; // Keep for compatibility if needed
        name?: string;
        disabled: boolean;
        // Add other potential properties from the store if needed
        // position?: [number, number] | null; 
        // status?: string; 
    }

    interface PageData {
        user: any;
        authorizedDevices?: FrontendDevice[]; // Updated property name and type
    }

    export let data: PageData;

    // Pre-compute colors for different speed ranges (Restore this section)
    const speedColors = Array.from({ length: 51 }, (_, i) => {
        const speed = i * 4; // 0, 4, 8, ..., 200
        return getSpeedColor(speed*1.85, 0, 200);
    });

    // Helper to parse hex/rgb (Restore this section)
    function parseColorString(colorStr: string): [number, number, number] | null {
        let match = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(colorStr);
        if (match) return [parseInt(match[1], 16), parseInt(match[2], 16), parseInt(match[3], 16)];
        match = /^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/i.exec(colorStr);
        if (match) {
             const r = parseInt(match[1], 10), g = parseInt(match[2], 10), b = parseInt(match[3], 10);
             if (!isNaN(r) && !isNaN(g) && !isNaN(b)) return [r, g, b];
        }
        return null;
    }

    // Color lookup function (Restore this section)
    function getColorForSpeed(speed: number | undefined | null): [number, number, number, number] {
        const defaultColorRgb: [number, number, number, number] = [0, 124, 191, 204];
        if (speed === undefined || speed === null) return defaultColorRgb;
        const index = Math.min(Math.max(0, Math.floor(speed / 4)), 50);
        const colorString = speedColors[index]; 
        if (typeof colorString !== 'string') {
            console.warn('getSpeedColor did not return a string, using default.');
            return defaultColorRgb;
        }
        const rgb = parseColorString(colorString); 
        if (!rgb) {
            console.warn(`Failed to parse color string: ${colorString}, using default.`);
            return defaultColorRgb;
        }
        return [rgb[0], rgb[1], rgb[2], 204]; 
    }

    // Define SAFE fallback defaults (Restore this section)
    const SAFE_DEFAULT_LONGITUDE = 8.54;
    const SAFE_DEFAULT_LATITUDE = 47.378;
    const SAFE_DEFAULT_ZOOM = 6;

    // Default view settings (Restore this section)
    const defaultView = {
        longitude: data.user?.longitude ?? SAFE_DEFAULT_LONGITUDE, 
        latitude: data.user?.latitude ?? SAFE_DEFAULT_LATITUDE,   
        zoom: data.user?.zoom ?? SAFE_DEFAULT_ZOOM,           
        pitch: 0,
        bearing: 0
    };
    let initialViewState = browser ? getInitialViewState(defaultView) : defaultView;
    $viewStateStore = initialViewState;

    let mapContainer: HTMLDivElement;
    let map: maplibregl.Map | null = null;
    let deckOverlayComponent: DeckGLOverlay;

    // --- Device State (Local Management) ---
    // REMOVED: let visibleDeviceIDs: Set<number> = new Set(); // Use Set
    // REMOVED: let visibleDeviceIDsArray: number[] = []; // Use Array for binding
    // REMOVED: $: visibleDeviceIDs = new Set(visibleDeviceIDsArray); // Derive Set from Array

    // Derive the list of device objects for the panel from the deviceData store
    let devicesForPanel: DeviceStoreEntry[] = [];
    $: {
        const storeData = ($deviceData ?? {}) as Record<number, DeviceStoreEntry>;
        const devicesArray = Object.values(storeData);
        devicesForPanel = devicesArray.sort((a, b) => (a.deviceId ?? 0) - (b.deviceId ?? 0));
    }

    // --- UI State ---
    let showDevicePanel = false; // Start closed
    let initialDevicesLoaded = false; // Flag to track first load
    let showDatePanel = true;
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

    // --- Reactive MVT URL Construction (Use STORE) ---
    let currentMvtUrl = ''; // Define here
    $: {
        console.log('[%s] Recalculating MVT URL because dependencies changed...', '+page.svelte', { visibleIDsCount: $selectedDeviceIDs.length, baseUrl, t_start_valid: isValid(t_start), t_end_valid: isValid(t_end) });
        if (baseUrl && $selectedDeviceIDs.length > 0 && isValid(t_start) && isValid(t_end)) {
            const startISO = formatISO(t_start);
            const endISO = formatISO(t_end);
            const urlTemplate = `${baseUrl}/api/v1/mvt/{z}/{x}/{y}.mvt`;
            currentMvtUrl = `${urlTemplate}?device_ids=${$selectedDeviceIDs.join(',')}&t_start=${encodeURIComponent(startISO)}&t_end=${encodeURIComponent(endISO)}&density_factor=${mvtDensityFactor}`;
            console.log('[MVT URL Calc] Updated URL (Using Store):%s', currentMvtUrl);
        } else {
            if (currentMvtUrl !== '') {
                 console.log('[MVT URL Calc] Clearing URL due to missing dependencies.');
            }
            currentMvtUrl = '';
        }
    }

    // *** Auto-open device panel on first data load ***
    $: {
        if (devicesForPanel.length > 0 && !initialDevicesLoaded) {
            showDevicePanel = true;
            initialDevicesLoaded = true;
            console.log("Device data loaded, auto-opening panel.");
        }
    }

    // *** Reactive Layer Configurations (Use STORE) ***
    $: deckLayerConfigs = [
        // --- MVT Layer (Historical Tracks) --- 
        {
            id: 'device-tracks-mvt',
            type: 'MVTLayer',
            visible: !!currentMvtUrl, 
            props: { 
                data: currentMvtUrl,
                binary: true,
                pointType: 'circle',
                filled: true,
                getFillColor: (feature: any) => {
                    const deviceId = feature?.properties?.deviceid;
                    if (deviceId !== undefined && $selectedDeviceIDs.includes(deviceId)) {
                        const speed = feature?.properties?.speed;
                        // Use the same color as line, or adjust alpha if you want
                        return getColorForSpeed(speed);
                    }
                    return [0, 0, 0, 0];
                },
                getLineColor: (feature: any) => {
                    const deviceId = feature?.properties?.deviceid;
                    if (deviceId !== undefined && $selectedDeviceIDs.includes(deviceId)) {
                        const speed = feature?.properties?.speed;
                        return getColorForSpeed(speed);
                    }
                    return [0, 0, 0, 0];
                },
                getLineWidth: (feature: any) => {
                    const deviceId = feature?.properties?.deviceid;
                    return (deviceId !== undefined && $selectedDeviceIDs.includes(deviceId)) ? 3 : 0;
                },
                lineWidthMinPixels: 1,
                getFilterValue: (d: any) => $selectedDeviceIDs.includes(d.properties.deviceid) ? 1 : 0,
                filterRange: [1, 1],
                onViewportLoad: rampUpDensity,
                pointRadiusMinPixels: 2
            },
            extensions: [new DataFilterExtension({ filterSize: 1 })],
            updateTriggers: { 
                getLineColor: [$selectedDeviceIDs, getColorForSpeed],
                getLineWidth: [$selectedDeviceIDs],
                getFilterValue: [$selectedDeviceIDs],
                data: [currentMvtUrl] 
            },
            pickable: true,
        },
        // --- Scatterplot Layer (Live Track) ---
        {
            id: 'live-track-scatterplot-layer',
            type: 'ScatterplotLayer',
            visible: true, // Always visible for now
            pickable: false, 
            props: {
                data: $scatterplot_data, // Use reactive store data
                getPosition: (d: any) => d.position,
                getRadius: (d: any) => d.size ?? 1, 
                getFillColor: (d: any) => d.color ?? [255, 0, 0, 255], 
                radiusMinPixels: 2,
                // radiusMaxPixels: 3, // Remove max radius constraint to match old behavior
            }
        },
        // --- Icon Layer (Live Devices) --- 
        {
            id: 'live-devices-icon-layer',
            type: 'IconLayer',
            visible: true, // Always visible for now
            pickable: true,
            props: {
                data: $iconLayer_data, // Use reactive store data
                iconAtlas: 'https://raw.githubusercontent.com/visgl/deck.gl-data/master/website/icon-atlas.png',
                iconMapping: {
                    marker: {x: 0, y: 0, width: 128, height: 128, mask: true, anchorY: 128}
                },
                getPosition: (d: any) => d.coordinates,
                getIcon: (d: any) => d.icon ?? 'marker', 
                getSize: (d: any) => d.size ?? 20, // Still uses data.size or defaults
                getColor: (d: any) => d.color ?? [0, 128, 0, 255], 
                sizeUnits: 'meters',
                sizeScale: 15, 
                sizeMinPixels: 30,
                sizeMaxPixels: 75,
                // billboard: true, // Remove billboard when using sizeUnits: 'meters'
            }
        },
    ].filter(config => config !== null); // Filter out any potential null configs

    // *** Reactive Statement to Trigger Data Processing ***
    $: if (browser && $LiveData) { 
        processData(); 
    }

    // *** Subscribe to followDevice store ***
    let currentFollowedDeviceId: number | null = null;
    followDevice.subscribe((value: number | null) => {
        currentFollowedDeviceId = value;
    });

    // *** Reactive Statement to Sync Store -> Map View ***
    let isFollowingTransition = false; // Flag to prevent feedback loop
    $: if (browser && map && $viewStateStore) {
        const mapCenter = map.getCenter();
        const currentZoom = map.getZoom();
        const currentPitch = map.getPitch();
        const currentBearing = map.getBearing();
        const storeState = $viewStateStore;

        // *** ADD LOGGING HERE ***
        console.log("Map Sync Check:", {
             following: currentFollowedDeviceId,
             mapLng: mapCenter.lng, storeLng: storeState.longitude,
             mapLat: mapCenter.lat, storeLat: storeState.latitude,
             mapZoom: currentZoom, storeZoom: storeState.zoom,
             mapPitch: currentPitch, storePitch: storeState.pitch,
             mapBearing: currentBearing, storeBearing: storeState.bearing
        });
        // *** END LOGGING ***

        // Check if map state significantly differs from store state
        const needsSync = 
            Math.abs(mapCenter.lng - storeState.longitude) > 0.00001 ||
            Math.abs(mapCenter.lat - storeState.latitude) > 0.00001 ||
            // Don't trigger sync based on zoom/pitch differences if following
            // Only check bearing difference
            (currentFollowedDeviceId !== null && Math.abs(currentBearing - storeState.bearing) > 0.1) || 
            // OR check all if *not* following (allows normal sync from URL etc.)
            (currentFollowedDeviceId === null && (
                 Math.abs(currentZoom - storeState.zoom) > 0.01 ||
                 Math.abs(currentPitch - storeState.pitch) > 0.1 ||
                 Math.abs(currentBearing - storeState.bearing) > 0.1
            ));

        if (needsSync && !isFollowingTransition) {
            console.log("Map Sync: View store changed, flying map. Following:", currentFollowedDeviceId);
            isFollowingTransition = true; 

            // Construct flyTo options - only include zoom/pitch if NOT following
            const flyToOptions: any = {
                center: [storeState.longitude, storeState.latitude],
                bearing: storeState.bearing,
                duration: 800, 
                easing: (t: number) => easeCubicInOut(t),
            };
            if (currentFollowedDeviceId === null) {
                 // Only sync zoom and pitch if we are NOT actively following a device
                 flyToOptions.zoom = storeState.zoom;
                 flyToOptions.pitch = storeState.pitch;
            }
            
            map.flyTo(flyToOptions);
            
            setTimeout(() => { isFollowingTransition = false; }, 900); 
        }
    }

    // *** Define baseUrl at top level, guarded by browser check ***
    let baseUrl = '';
    if (browser) {
        const protocol = window.location.protocol;
        const host = window.location.host;
        baseUrl = `${protocol}//${host}`;
    }

    // onMount: Initialize stores and map
    onMount(() => {
        const authorizedDevs = data.authorizedDevices ?? []; 
        console.log("[+page.svelte onMount] Received data.authorizedDevices:", JSON.stringify(authorizedDevs));
        
        if (authorizedDevs.length > 0) {
            console.log("Initializing deviceData store with fetched authorized devices...");
            const initialDeviceStoreData: { [key: number]: any } = {};
            authorizedDevs.forEach(device => {
                initialDeviceStoreData[device.id] = {
                    id: device.id,       
                    deviceId: device.id, 
                    name: device.name,    
                    disabled: device.disabled,
                };
            });
            deviceData.set(initialDeviceStoreData);

            // Set initial visibility using the STORE
            selectedDeviceIDs.set(authorizedDevs.map(d => d.id));
            console.log("Initialized shared selectedDeviceIDs store:", get(selectedDeviceIDs));
        } else {
            console.log("No authorized devices received from layout load.");
            deviceData.set({}); 
            // Clear the STORE
            selectedDeviceIDs.set([]); 
            console.log("Cleared shared selectedDeviceIDs store.");
        }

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

            // Force resize after a short delay
            setTimeout(() => map?.resize(), 100);
        });

        // --- 4. Sync View State (MapLibre -> Store/URL) ---
        map.on('moveend', () => {
            if (!map || isFollowingTransition) return; // Skip update if map is animating from store change
            
            const center = map.getCenter();
            const newViewState = {
                longitude: center.lng,
                latitude: center.lat,
                zoom: map.getZoom(),
                pitch: map.getPitch(),
                bearing: map.getBearing(),
            };
            // console.log("Map Sync: moveend updating store:", newViewState);
            viewStateStore.set(newViewState); // Update store from map interaction
            if (browser) {
                updateURL(newViewState);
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

    // --- Date State --- (Keep t_start, t_end here for binding)
    let t_end: Date = new Date();
    let t_start: Date = subYears(t_end, 1); // Default to last 1 year

    // *** Handler for Device Toggle Event ***
    function handleToggleDevice(event: CustomEvent<{deviceId: number, checked: boolean}>) {
        const { deviceId, checked } = event.detail;
        console.log(`[+page.svelte] handleToggleDevice: ID=${deviceId}, Checked=${checked}`); // Debug log
        selectedDeviceIDs.update(currentIDs => {
            if (checked) {
                // Add ID if not already present
                return [...new Set([...currentIDs, deviceId])];
            } else {
                // Remove ID
                return currentIDs.filter(id => id !== deviceId);
            }
        });
    }
    // *** End Handler ***

</script>

<div class="page-container">
    <div class="map-container" bind:this={mapContainer}>
        {#if map}
            <DeckGLOverlay
                bind:this={deckOverlayComponent}
                {map}
                layerConfigs={deckLayerConfigs} 
            />
        {:else if map && (!data.authorizedDevices || data.authorizedDevices.length === 0)}
             <p class="no-devices-message">No authorized devices found for this user.</p>
        {/if}
    </div>

    <!-- Device Panel - Use Component -->
    {#if data.authorizedDevices && data.authorizedDevices.length > 0}
        {#if showDevicePanel}
            <DevicePanel
                devices={devicesForPanel} 
                selectedDeviceIDs={$selectedDeviceIDs}
                on:close={() => showDevicePanel = false}
                on:setAll={() => $selectedDeviceIDs = devicesForPanel.map(d => d.deviceId)}
                on:setNone={() => $selectedDeviceIDs = []}
                on:toggleDevice={handleToggleDevice}
            />
        {:else}
            <button class="open-button device-open-button" on:click={() => showDevicePanel = true} title="Show Devices">☰ Devices</button>
        {/if}
    {/if}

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

    /* Styling for Date Panel Wrapper */
    .date-panel-wrapper {
        position: absolute;
        top: 10px;
        right: 50px; /* Match the date open button positioning */
        z-index: 10; /* Ensure it's above the map */
        background: rgba(255, 255, 255, 0.9); /* Optional: add background/styling */
        border-radius: 4px;
        box-shadow: 0 2px 4px rgba(0,0,0,0.2);
    }

</style>