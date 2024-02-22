import { writable, derived } from 'svelte/store';
import { LiveData, viewStateStore, followDevice } from "../store.js";
import { easeCubicInOut } from 'd3-ease';

const latestDevicePosition = derived(
    [LiveData, followDevice],
    ([$LiveData, $followDevice], set) => {
        console.log("Checking for updates in LiveData and followDevice", $followDevice);
        if ($followDevice && $followDevice !== null) { // null value indicates "Don't Follow"
            const deviceId = $followDevice;
            console.log('followDevice: ', $followDevice);

            if (deviceId !== null) {
                const latestPosition = Object.values($LiveData.positions).find(position => position.deviceId === deviceId);
                console.log("Latest position found:", latestPosition);
                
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
