import { writable } from 'svelte/store';

export interface ViewState {
    longitude: number;
    latitude: number;
    zoom: number;
    pitch: number;
    bearing: number;
    transitionDuration?: number;
}

export const viewStateStore = writable<ViewState>({
    longitude: 0,
    latitude: 0,
    zoom: 10,
    pitch: 0,
    bearing: 0,
    transitionDuration: 0
}); 