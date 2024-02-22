import { writable, derived } from 'svelte/store';
import { LiveData, viewStateStore, followDevice } from "../store.js";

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

                // Directly update viewStateStore here
                if (latestPosition) {
                    const { latitude, longitude } = latestPosition;
                    viewStateStore.update(state => ({
                        ...state,
                        latitude,
                        longitude,
                        transitionDuration: 800,
                        //transitionEasing: "Ease-In-Cubic",
                    }));
                    console.log("viewStateStore updated with new coordinates:", latitude, longitude);
                }

                return latestPosition || null;
            }
        }
        return null;
    }
);

export { latestDevicePosition };
