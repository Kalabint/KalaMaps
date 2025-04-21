import { LiveData, deviceData } from '$lib/stores';
import { writable, derived, get } from 'svelte/store';
import { scatterplot_data, iconLayer_data } from '$lib/stores';
import { updateViewStateWithLatestDevicePosition } from '$lib/live/deviceFollower';

// Entrypoint for the data processing script
export function processData() {
    extractLatLonPerDevice();
    updateScatterplotData();
    updateViewStateWithLatestDevicePosition();

}

function updateScatterplotData() {
  const currentLiveData = get(LiveData); // Correctly access the current value of LiveData store

  // Check if currentLiveData.positions exists and has data
  if (!currentLiveData.positions || Object.keys(currentLiveData.positions).length === 0) {
    console.warn("LiveData.positions hasn't any data yet");
    return; // Early return to avoid further execution
  }

  const livePositions = Object.values(currentLiveData.positions);

  // *** Log before update ***
  console.log("[dataProcessing] Scatterplot: Updating with positions count:", livePositions.length);

  scatterplot_data.update(currentData => {
    const newData = livePositions.map(position => ({
      position: [position.longitude, position.latitude],
      size: 5, // Assuming a fixed size; adjust as needed
      color: [255, 0, 0, 255] // Assuming a fixed color; adjust as needed
    }));

    // *** Log data being returned ***
    const nextData = [...currentData, ...newData];
    // console.log("[dataProcessing] Scatterplot: New total points:", nextData.length); // Potentially verbose
    return nextData;
  });
}
  


function extractLatLonPerDevice() {
  const currentLiveData = get(LiveData);
  const currentDeviceData = get(deviceData);
  
  // Initialize as a null-prototype object for cleaner key handling in JS
  let processedData = Object.create(null); 

  // *** Log input data ***
  // console.log("[dataProcessing] IconLayer: Processing LiveData positions count:", Object.keys(currentLiveData.positions || {}).length);
  // console.log("[dataProcessing] IconLayer: Processing deviceData keys:", Object.keys(currentDeviceData || {}));

  Object.values(currentLiveData.positions || {}).forEach(position => {
      const deviceId = position.deviceId;
      const deviceIdStr = String(deviceId); // Ensure string key

      // Define structure with optional name
      // Remove TypeScript type annotation
      let deviceEntry = {
          coordinates: [position.longitude, position.latitude],
          icon: 'marker', // Set default icon name to match mapping
          size: 20, // Default size for icon layer
          color: [0, 128, 0, 255], // Default color
          deviceId: deviceId, // Keep original ID for data
          category: 'default', // This should be dynamically determined as needed
          name: undefined // Initialize optional name
      };

      // Conditionally add the name if it exists and is not empty
      if (currentDeviceData[deviceId] && currentDeviceData[deviceId].name) {
          deviceEntry.name = currentDeviceData[deviceId].name;
      }

      // Check if the device already exists using the 'in' operator
      if (deviceIdStr in processedData) {
          // Update existing device
          processedData[deviceIdStr].coordinates = deviceEntry.coordinates;
          if (deviceEntry.name) {
              processedData[deviceIdStr].name = deviceEntry.name;
          }
      } else {
          // Create new entry using string key
          processedData[deviceIdStr] = deviceEntry;
      }
  });

  const processedDataArray = Object.values(processedData);
  
  // *** Log before set ***
  console.log("[dataProcessing] IconLayer: Setting data with count:", processedDataArray.length, "Data:", JSON.stringify(processedDataArray).substring(0, 200) + "..."); // Log snippet

  iconLayer_data.set(processedDataArray); // Update the iconLayer_data store with the processed data
} 