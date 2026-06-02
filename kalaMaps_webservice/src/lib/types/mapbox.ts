export type { Map, LngLatLike, AnimationOptions, CameraOptions, MapLibreEvent } from 'maplibre-gl';

export enum ViewportPriority {
	INITIAL_LOAD = 0,
	URL_SYNC = 1,
	DEVICE_FOLLOW = 2,
	USER_INTERACTION = 3
}
