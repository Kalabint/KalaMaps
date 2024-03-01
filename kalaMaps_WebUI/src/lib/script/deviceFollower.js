import { writable, derived, get } from 'svelte/store';
import { LiveData, followDevice } from "../store.js";
import { viewStateStore } from "../DeckGL/kalaMapsConfig";
import { easeCubicInOut } from 'd3-ease';
import { FlyToInterpolator } from '@deck.gl/core';

export function updateViewStateWithLatestDevicePosition() {
    const $LiveData = get(LiveData);
    const $followDevice = get(followDevice);

    if ($followDevice) {
        const deviceId = $followDevice;
        const latestPosition = Object.values($LiveData.positions).find(position => position.deviceId === deviceId);
        console.log("Latest PostitiondeviceFollower: ", latestPosition)
        if (latestPosition) {
            viewStateStore.update(state => {
                const updatedState = {
                    ...state,
                    longitude: latestPosition.longitude,
                    latitude: latestPosition.latitude,
                    transitionDuration: 800,
                    transitionEasing: easeCubicInOut,
                    transitionInterpolator: new FlyToInterpolator({speed: 1.5}),
                    transitionInterruption: 'SNAP_TO_END',
                    // Update bearing if pitch > 15
                    ...(state.pitch > 15 && {bearing: latestPosition.course})
                };
                return updatedState;
            });
        }
    }
}
