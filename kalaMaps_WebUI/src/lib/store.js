// store.js
import { writable } from 'svelte/store';

// Initializes the store with the default map center and zoom level
export const viewStateStore = writable({
    longitude: 8.5403,
    latitude: 47.378,
    zoom: 15,
    maxZoom: 25,
    pitch: 0,
    bearing: 0
});

// MapLayerSettings store
export const kalaMapLayerSettings = writable({
    dim_speed: '0:600',
    DIM_deviceid: '1,12,14,28,30,31,32,33,34,35,36,38',
    TimeRange: 'P6000D/PRESENT',
    Styles: 'Device based Styler',    
});

// Initializes the store with `false`, indicating that the overlay is initially hidden
export const isOpen = writable(false);



