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
    import DeckGLOverlay from '$lib/components/map/DeckGLOverlay.svelte';
    import Sidebar from '$lib/components/Sidebar.svelte';
    import type { PickingInfo } from '@deck.gl/core';
    import { logger } from '$lib/logger';
    import 'maplibre-gl/dist/maplibre-gl.css';

        import {
        subDays, // Re-add subDays specifically for initial state
        formatISO, // Keep formatISO if used elsewhere (e.g., MVT URL)
        isValid, // Keep isValid if used elsewhere
        subYears,
        format,
        parseISO
    } from 'date-fns';

    import { easeCubicInOut } from 'd3-ease';

    import {
        DataFilterExtension
    } from '@deck.gl/extensions';

    // *** Live Data Imports ***
    import { 
        LiveData, 
        scatterplot_data, 
        iconLayer_data, 
        deviceData, 
        followDevice
    } from '$lib/stores/shared';

    // selectedDeviceIDs store (with helper methods) lives in devices store
    import { selectedDeviceIDs } from '$lib/stores/devices';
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

        // Add standard map controls with custom positioning for mobile
        const isMobile = window.matchMedia('(max-width: 767px)').matches;
        
        // On mobile, move controls away from browser UI elements
        if (isMobile) {
            // For mobile, place navigation controls at top-left instead
            map.addControl(new maplibregl.NavigationControl(), 'top-left');
            
            // On mobile, place scale in a visible area
            map.addControl(new maplibregl.ScaleControl({
                maxWidth: 100,
                unit: 'metric'
            }), 'bottom-left');
            
            // Move attribution to a visible area on mobile
            map.addControl(new maplibregl.AttributionControl({ compact: true }), 'top-left');
        } else {
            // Desktop controls in standard positions
            map.addControl(new maplibregl.NavigationControl(), 'top-right');
            map.addControl(new maplibregl.ScaleControl({
                maxWidth: 100,
                unit: 'metric'
            }), 'bottom-left');
            map.addControl(new maplibregl.AttributionControl({ compact: false }), 'bottom-right');
        }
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
            
            // Handle mobile browser UI bars resizing the viewport
            if (browser) {
                // Initial trigger to make sure map fits viewport correctly
                adjustMapForMobile();
                
                // Handle orientation changes and browser UI show/hide
                window.addEventListener('resize', handleViewportChange);
                window.addEventListener('orientationchange', handleViewportChange);
                
                // iOS Safari specific workaround for address bar show/hide
                window.addEventListener('scroll', delayedMapResize);
                
                // Add visual viewport listeners for modern browsers
                if (window.visualViewport) {
                    window.visualViewport.addEventListener('resize', handleViewportChange);
                    window.visualViewport.addEventListener('scroll', handleViewportChange);
                }
            }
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

    // Handle viewport changes (browser UI appearing/disappearing)
    function handleViewportChange() {
        if (!map) return;
        adjustMapForMobile();
        // Delay resize to catch complete UI changes
        setTimeout(() => map?.resize(), 150);
    }
    
    // Helper for iOS Safari that tends to hide/show UI bars on scroll
    let resizeTimeout: ReturnType<typeof setTimeout> | null = null;
    function delayedMapResize() {
        if (resizeTimeout) clearTimeout(resizeTimeout);
        resizeTimeout = setTimeout(() => {
            if (map) map.resize();
        }, 300);
    }
    
    // Adjust map container to account for browser UI overlaps
    function adjustMapForMobile() {
        if (!map || !mapContainer) return;
        
        // Get actual usable viewport height
        const viewportHeight = window.visualViewport ? 
            window.visualViewport.height : 
            window.innerHeight;
            
        // Check if we're on mobile
        const isMobile = window.matchMedia('(max-width: 767px)').matches;
        
        if (isMobile) {
            // Apply the viewport height to the map container
            mapContainer.style.height = `${viewportHeight}px`;
        } else {
            // Reset to percentage height on desktop
            mapContainer.style.height = '100%';
        }
    }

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
    

</script>

<div class="page-container">
    <!-- Map content container -->
        <!-- Sidebar overlay -->
        <Sidebar
            devices={data.authorizedDevices ?? []}
            selectedDeviceIDs={$selectedDeviceIDs}
            bind:t_start
            bind:t_end
        />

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
</div>

<style>
    /* Add global reset for body margin/padding */
    :global(body) {
        margin: 0;
        padding: 0;
        height: 100%;
        overflow: hidden;
        position: fixed;
        width: 100%;
    }

    :global(html) {
        height: 100%;
        overflow: hidden;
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
        height: 100%;
        position: fixed;
        top: 0;
        bottom: 0;
        left: 0;
        right: 0;
        display: flex;
        flex-direction: column;
    }
    
    /* Content container takes available space between safe areas */
    /* Clean up - removed unused CSS */

    /* Overlay sidebar above map */
    .sidebar {
        position: absolute;
        top: 0;
        left: 0;
        z-index: 1000; /* higher than maplibre canvas */
    }

    .map-container {
        position: absolute;
        width: 100%;
        height: 100%;
        left: 0;
        top: 0;
        right: 0;
        bottom: 0;
        z-index: 1;
        overflow: hidden;
    }

    :global(.maplibregl-canvas) {
        outline: none;
        position: relative; /* Ensure proper stacking context */
        z-index: 1; /* Keep map canvas below UI elements */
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

:root {
        --sidebar-width: 450px; /* keep in sync with sidebar width */
    }

    /* Position MapLibre bottom-left control group to the right of sidebar on desktop */
    :global(.maplibregl-ctrl-bottom-left) {
        left: var(--sidebar-width);
        right: auto;
        bottom: 20px;
        transition: left 0.3s ease;
    }

    /* On mobile/tablet revert to default corner */
    @media (max-width: 1023px) {
        :global(.maplibregl-ctrl-bottom-left) {
            left: 10px;
            bottom: 10px; /* Default position */
        }
        
        /* Adjust top controls to avoid notches and status bars */
        :global(.maplibregl-ctrl-top-left),
        :global(.maplibregl-ctrl-top-right) {
            top: 60px; /* Move down from the top where browser controls often appear */
        }
        
        /* Move bottom-right controls up */
        :global(.maplibregl-ctrl-bottom-right) {
            bottom: 70px;
        }
    }
    
    /* Stack controls in mobile to avoid overlap */
    @media (max-width: 767px) {
        :global(.maplibregl-ctrl-group) {
            margin: 5px 0;
        }
    }

</style>