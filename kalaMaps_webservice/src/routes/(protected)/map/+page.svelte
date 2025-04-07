<!-- Main Map Interface component -->
<script lang="ts">
    import { onMount, onDestroy } from 'svelte';
    import maplibregl from 'maplibre-gl';
    import { viewStateStore } from '$lib/stores/viewState';
    import { updateURL, getInitialViewState } from '$lib/utils/viewStateUrl';
    import { browser } from '$app/environment';
    import { pushState } from '$app/navigation';

    interface PageData {
        user: any;
    }

    export let data: PageData;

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
    let map: maplibregl.Map;

    onMount(() => {
        if (!mapContainer) return;

        map = new maplibregl.Map({
            container: mapContainer,
            style: 'https://tiles.openfreemap.org/styles/liberty',
            center: [initialViewState.longitude, initialViewState.latitude],
            zoom: initialViewState.zoom,
            pitch: initialViewState.pitch,
            bearing: initialViewState.bearing
        });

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
        });
    });

    onDestroy(() => {
        if (map) {
            map.remove();
        }
    });
</script>

<div class="map-container" bind:this={mapContainer}></div>

<style>
    .map-container {
        width: 100vw;
        height: 100vh;
    }

    :global(.maplibregl-canvas) {
        outline: none;
    }
</style>