import { writable, derived, get } from 'svelte/store';
import { LiveData, followDevice } from "../store.js";
import { viewStateStore } from "../DeckGL/kalaMapsConfig";
import { easeCubicInOut } from 'd3-ease';
import { FlyToInterpolator } from '@deck.gl/core';

// Throttling mechanism
let isThrottled = false;

export function updateViewStateWithLatestDevicePosition() {
    if (isThrottled) return; // Exit if the function call is throttled
    isThrottled = true;
    setTimeout(() => { isThrottled = false; }, 500); // Reset throttling after 250ms

    const $LiveData = get(LiveData);
    const $followDevice = get(followDevice);

    if ($followDevice) {
        const deviceId = $followDevice;
        const latestPosition = Object.values($LiveData.positions).find(position => position.deviceId === deviceId);
        if (latestPosition) {
            viewStateStore.update(state => {
                const minSpeedInKmH = 4; // Min Speed for turning the Map View into Travel direction
                const minSpeedInKnots = minSpeedInKmH * 0.539957; // MinSpeedKmH to Knots Conversion
                const updatedState = {
                    ...state,
                    longitude: latestPosition.longitude,
                    latitude: latestPosition.latitude,
                    transitionDuration: 800,
                    transitionEasing: easeCubicInOut,
                    transitionInterpolator: new FlyToInterpolator({speed: 1.5}),
                    transitionInterruption: 'SNAP_TO_END',
                    ...(state.pitch > 15 && latestPosition.speed > minSpeedInKnots && {bearing: latestPosition.course}),
                };
                return updatedState;
            });
        }
    }
}
