import { writable, get } from 'svelte/store';
import { LiveData, followDevice, deviceData } from "$lib/stores/shared";
import { viewStateStore } from "$lib/stores/viewState";
import { easeCubicInOut } from 'd3-ease';
import { LinearInterpolator } from '@deck.gl/core';

// Keep track of the previously followed device ID
let previousFollowedDeviceId: number | null = get(followDevice); // Initialize with current state

// Throttling mechanism
let isThrottled = false;
const THROTTLE_DELAY = 500; // ms

export function updateViewStateWithLatestDevicePosition() {
    if (isThrottled) return; 
    isThrottled = true;
    setTimeout(() => { isThrottled = false; }, THROTTLE_DELAY); 

    const $LiveData = get(LiveData);
    const currentFollowId = get(followDevice); // Get current value
    const $deviceData = get(deviceData); // Get device data for names
    
    // Helper to get device name or ID string
    const getDeviceNameOrId = (id: number | null): string => {
        if (id === null) return 'none';
        return $deviceData?.[id]?.name ?? `ID ${id}`;
    };

    // --- Handle Initial Follow Transition --- 
    if (currentFollowId !== null && previousFollowedDeviceId === null) {
        // Use helper for name
        console.log(`[Follower] Start following detected: ${getDeviceNameOrId(currentFollowId)}`);
        const lastPosition = $LiveData?.positions?.[currentFollowId];
        if (lastPosition && typeof lastPosition.latitude === 'number' && typeof lastPosition.longitude === 'number') {
             // Use helper for name
            console.log(`[Follower] Initiating transition for ${getDeviceNameOrId(currentFollowId)} to last known:`, lastPosition);
            viewStateStore.update(currentState => ({
                ...currentState,
                longitude: lastPosition.longitude,
                latitude: lastPosition.latitude,
                transitionDuration: 800, 
                transitionEasing: easeCubicInOut,
                transitionInterpolator: new LinearInterpolator(),
                transitionInterruption: 'SNAP_TO_END',
            }));
            previousFollowedDeviceId = currentFollowId; 
            return; 
        }
    }
    // --- End Initial Follow Transition ---

    if (currentFollowId !== previousFollowedDeviceId) {
        previousFollowedDeviceId = currentFollowId;
    }

    // Original logic for ongoing following
    if (currentFollowId && $LiveData.positions) {
        const latestPosition = $LiveData.positions[currentFollowId]; 

        if (!latestPosition) {
            return; 
        }

        // Coordinate Validation
        if (typeof latestPosition.latitude !== 'number' || typeof latestPosition.longitude !== 'number' || (latestPosition.latitude === 0 && latestPosition.longitude === 0)) {
             // Use helper for name
             console.warn(`[Follower] Ignoring invalid position data for ${getDeviceNameOrId(currentFollowId)}:`, latestPosition);
            return; 
        }

            viewStateStore.update(state => {
            if (!state) {
                 // Use helper for name (though state is null, context helps)
                 console.warn(`[Follower] Update aborted for ${getDeviceNameOrId(currentFollowId)}: current state is null/undefined.`);
                 return state; 
            }

            const tolerance = 0.000001; 
            if (Math.abs(state.longitude - latestPosition.longitude) < tolerance &&
                Math.abs(state.latitude - latestPosition.latitude) < tolerance) {
                return state; 
            }

            const minSpeedInKmH = 4; 
            const minSpeedInKnots = minSpeedInKmH * 0.539957; 
            
                const updatedState = {
                    ...state,
                    longitude: latestPosition.longitude,
                    latitude: latestPosition.latitude,
                    transitionDuration: 800,
                    transitionEasing: easeCubicInOut,
                transitionInterpolator: new LinearInterpolator(),
                    transitionInterruption: 'SNAP_TO_END',
                ...(state && state.pitch > 15 && latestPosition.speed > minSpeedInKnots && latestPosition.course !== undefined && {bearing: latestPosition.course}),
                };
                return updatedState;
            });
    }
} 