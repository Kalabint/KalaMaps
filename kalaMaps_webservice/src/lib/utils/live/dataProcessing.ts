import { LiveData, deviceData } from '$lib/stores/shared';
import { writable, derived, get } from 'svelte/store';
import { scatterplot_data, iconLayer_data } from '$lib/stores/shared';
import { updateViewStateWithLatestDevicePosition } from '$lib/utils/live/deviceFollower';

// --- Configuration for Trail ---
const MAX_TRAIL_AGE_MS = 1 * 60 * 60 * 1000; // 1 hour in milliseconds
// --- End Configuration ---

// Entrypoint for the data processing script
export function processData() {
    extractLatLonPerDevice();
    updateScatterplotData();
    updateViewStateWithLatestDevicePosition();
}

function updateScatterplotData() {
  const currentLiveData = get(LiveData);

  if (!currentLiveData.positions || Object.keys(currentLiveData.positions).length === 0) {
    return; // No positions to process
  }

  // Get the latest position objects for all devices
  const livePositions = Object.values(currentLiveData.positions);

  // Map only the new points received (latest for each device)
  const newPoints = livePositions.map(position => ({
    position: [position.longitude, position.latitude],
    size: 5, // Constant size
    color: [255, 0, 0, 255], // Constant color
    timestamp: position.fixTime // Ensure timestamp is included
  }));

  scatterplot_data.update(currentData => {
    // Append new points
    const combinedData = [...currentData, ...newPoints];

    const now = Date.now();

    // Filter to keep only points within the last hour
    const filteredData = combinedData.filter(point => {
        try {
            // Ensure timestamp exists before trying to parse
            if (!point?.timestamp) return false;
            const pointTimestamp = new Date(point.timestamp).getTime();
            // Check if timestamp is valid and within the allowed age
            return !isNaN(pointTimestamp) && (now - pointTimestamp) <= MAX_TRAIL_AGE_MS;
        } catch (e) {
            console.warn("[dataProcessing] Scatterplot: Error parsing timestamp during filtering, discarding point.", point.timestamp, e);
            return false; // Discard points with bad timestamps
        }
    });
    return filteredData;
  });
}

function extractLatLonPerDevice() {
  const currentLiveData = get(LiveData);
  const currentDeviceData = get(deviceData);

  let processedData = Object.create(null); 

  Object.values(currentLiveData.positions || {}).forEach(position => {
      // Ensure position object and coordinates are valid before proceeding
      if (!position || typeof position.longitude !== 'number' || typeof position.latitude !== 'number') {
          console.warn("[dataProcessing] IconLayer: Skipping invalid position object:", position);
          return; // Skip this iteration
      }

      const deviceId = position.deviceId;
      const deviceIdStr = String(deviceId); 

      let deviceEntry = {
          coordinates: [position.longitude, position.latitude],
          icon: 'marker', 
          size: 20, 
          color: [0, 128, 0, 255],
          deviceId: deviceId,
          category: 'default', 
          name: undefined, 
          timestamp: position.fixTime
      };

      if (currentDeviceData?.[deviceId]?.name) {
          deviceEntry.name = currentDeviceData[deviceId].name;
      }

      // Overwrite entry for the deviceId (always use the latest)
      processedData[deviceIdStr] = deviceEntry;
  });

    const processedDataArray = Object.values(processedData);
  iconLayer_data.set(processedDataArray);
} 