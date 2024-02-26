import { writable, derived } from 'svelte/store';
import { LiveData, followDevice } from "../store.js";
import { viewStateStore } from "../DeckGL/kalaMapsConfig";
import { easeCubicInOut } from 'd3-ease';
import { FlyToInterpolator } from '@deck.gl/core';

const latestDevicePosition = derived(
    [LiveData, followDevice],
    ([$LiveData, $followDevice], set) => {
        if ($followDevice && $followDevice !== null) {
            const deviceId = $followDevice;

            if (deviceId !== null) {
                const latestPosition = Object.values($LiveData.positions).find(position => position.deviceId === deviceId);
                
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

                return latestPosition || null;
            }
        }
        return null;
    }, null // Initial value of the derived store can be set to null or any relevant initial state
);

export { latestDevicePosition };