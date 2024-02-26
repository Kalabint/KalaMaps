import { writable, derived } from 'svelte/store';
import { LiveData, followDevice } from "../store.js";
import { viewStateStore } from "../DeckGL/kalaMapsConfig"
import { easeCubicInOut } from 'd3-ease';
import { FlyToInterpolator } from '@deck.gl/core';

const latestDevicePosition = derived(
    [LiveData, followDevice],
    ([$LiveData, $followDevice], set) => {
        if ($followDevice && $followDevice !== null) { // null value indicates "Don't Follow"
            const deviceId = $followDevice;

            if (deviceId !== null) {
                const latestPosition = Object.values($LiveData.positions).find(position => position.deviceId === deviceId);
                
                if (latestPosition) {
                    // Update viewStateStore directly here
                    viewStateStore.update(state => {
                        console.log("Previous state:", state);
                        const updatedState = {
                            ...state,
                            longitude: latestPosition.longitude,
                            latitude: latestPosition.latitude,
                            transitionDuration: 800,
                            transitionEasing: easeCubicInOut,
                            transitionInterpolator: new FlyToInterpolator({speed: 1.5}),
                        };
                        console.log("Updated state with new coordinates:", updatedState);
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