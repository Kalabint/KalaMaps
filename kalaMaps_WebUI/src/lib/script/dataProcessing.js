import { LiveData, deviceData } from '../store.js';
import { writable, derived, get } from 'svelte/store';
import { scatterplot_data, iconLayer_data } from '../DeckGL/kalaMapsConfig.js';
import { updateViewStateWithLatestDevicePosition } from './deviceFollower.js';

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

  scatterplot_data.update(currentData => {
    const newData = livePositions.map(position => ({
      position: [position.longitude, position.latitude],
      size: 5, // Assuming a fixed size; adjust as needed
      color: [255, 0, 0, 255] // Assuming a fixed color; adjust as needed
    }));

    // Directly return the new data array appended to currentData
    return [...currentData, ...newData];
  });
}
  


function extractLatLonPerDevice() {
  const currentLiveData = get(LiveData);
  const currentDeviceData = get(deviceData);

  // Initialize or retrieve the existing processed data structure
  let processedData = {}; // This could also be a fetching mechanism if the data is stored elsewhere

  Object.values(currentLiveData.positions).forEach(position => {
      const deviceId = position.deviceId;

      // Initially set up the object without the name
      let deviceEntry = {
          coordinates: [position.longitude, position.latitude],
          icon: 'default', // Adjust as necessary
          size: 5,
          color: [0, 128, 0, 255],
          deviceId: deviceId,
          category: 'default' // This should be dynamically determined as needed
      };

      // Conditionally add the name if it exists and is not empty
      if (currentDeviceData[deviceId] && currentDeviceData[deviceId].name) {
          deviceEntry.name = currentDeviceData[deviceId].name;
      }

      // Check if the device already exists in the processed data
      if (processedData.hasOwnProperty(deviceId)) {
          // Update only the coordinates for existing device IDs
          processedData[deviceId].coordinates = deviceEntry.coordinates;
          // Conditionally update the name if it exists
          if (deviceEntry.name) {
              processedData[deviceId].name = deviceEntry.name;
          }
      } else {
          // Create new entries for missing device IDs
          processedData[deviceId] = deviceEntry;
      }
  });

    // Convert the object back to an array for compatibility with visualization libraries if necessary
    const processedDataArray = Object.values(processedData);
    // console.log('Processed icon layer data: ', processedDataArray);

    iconLayer_data.set(processedDataArray); // Update the iconLayer_data store with the processed data
}