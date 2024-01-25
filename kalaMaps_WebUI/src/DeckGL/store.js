// store.js
import { writable } from 'svelte/store';

export const viewStateStore = writable({
    longitude: 8.5403,
    latitude: 47.378,
    zoom: 15,
    maxZoom: 25,
    pitch: 0,
    bearing: 0
});
