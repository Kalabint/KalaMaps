import { writable, derived, get } from 'svelte/store';
import { LiveData, followDevice } from "$lib/stores";
import { viewStateStore } from "$lib/stores/viewState";
import { easeCubicInOut } from 'd3-ease';
import { FlyToInterpolator } from '@deck.gl/core';

// Throttling mechanism
let isThrottled = false;

export function updateViewStateWithLatestDevicePosition() {
    console.log("[Follower] updateViewStateWithLatestDevicePosition called."); // Log entry
    
    if (isThrottled) {
        // console.log("[Follower] Throttled."); // Optional: Log if throttled
        return; 
    }
    isThrottled = true;
    setTimeout(() => { isThrottled = false; }, 500); 

    const $LiveData = get(LiveData);
    const $followDevice = get(followDevice);
    
    console.log("[Follower] Following Device ID:", $followDevice); // Log followed device ID

    if ($followDevice && $LiveData.positions) {
        const deviceId = $followDevice;
        const devicePositions = Object.values($LiveData.positions).filter(p => p.deviceId === deviceId);
        devicePositions.sort((a, b) => (b.fixTime || b.id || 0) - (a.fixTime || a.id || 0)); 
        
        const latestPosition = devicePositions[0];

        if (latestPosition) {
            console.log("[Follower] Found latest position:", latestPosition);
            viewStateStore.update(state => {
                console.log("[Follower] Updating viewStateStore. Current state:", JSON.stringify(state)); // Log state before update
                if (!state) {
                     console.log("[Follower] Update aborted: current state is null/undefined.");
                     return state; 
                }

                const minSpeedInKmH = 4; 
                const minSpeedInKnots = minSpeedInKmH * 0.539957; 
                
                const updatedState = {
                    ...state,
                    longitude: latestPosition.longitude,
                    latitude: latestPosition.latitude,
                };

                if (state.pitch > 15 && latestPosition.speed > minSpeedInKnots && latestPosition.course !== undefined) {
                    updatedState.bearing = latestPosition.course;
                    console.log("[Follower] Updating bearing to:", latestPosition.course);
                }
                
                const finalState = { ...state, ...updatedState };
                console.log("[Follower] New view state calculated:", JSON.stringify(finalState)); // Log state after update
                return finalState;
            });
        } else {
             console.log("[Follower] No position found for device ID:", deviceId);
        }
    } else {
         if (!$followDevice) console.log("[Follower] Not following any device.");
         if (!$LiveData.positions) console.log("[Follower] LiveData.positions is missing.");
    }
} 