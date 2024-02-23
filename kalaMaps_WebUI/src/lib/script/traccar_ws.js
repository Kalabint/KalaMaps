import { LiveData } from '../store.js'; // Adjust path as necessary
import { writable, derived, get } from 'svelte/store';
import { scatterplot_data, iconLayer_data } from '../DeckGL/kalaMapsConfig.js';

let socket = null;

export function openTRCWebSocket() {
    if (socket === null) {
        socket = new WebSocket('wss://trc.example.com/api/socket');
        socket.onopen = () => console.log('WebSocket connection opened');
        socket.onmessage = (event) => {
            const data = JSON.parse(event.data);

            LiveData.update(currentData => {
                // New integration: Update scatterplot data with positions
                if(data.positions) {
                    updateScatterplotData(data.positions);
                    extractLatLonPerDevice();
                }



                // Assuming devices and positions are objects indexed by their IDs
                let updatedDevices = { ...currentData.devices };
                let updatedPositions = { ...currentData.positions };

                // Process new or updated devices
                if (data.devices) {
                    data.devices.forEach(device => {
                        updatedDevices[device.id] = { ...updatedDevices[device.id], ...device };
                    });
                }

                // Process new or updated positions
                if (data.positions) {
                    data.positions.forEach(position => {
                        // Update the device's positionId with the latest position
                        if (updatedDevices[position.deviceId]) {
                            updatedDevices[position.deviceId].positionId = position.id;
                        }
                        // Store or update the position
                        updatedPositions[position.id] = position;
                    });

                    // Ensure only the latest position for each device is kept
                    Object.keys(updatedDevices).forEach(deviceId => {
                        const device = updatedDevices[deviceId];
                        if (device.positionId) {
                            Object.keys(updatedPositions).forEach(positionId => {
                                if (positionId != device.positionId && updatedPositions[positionId].deviceId == deviceId) {
                                    delete updatedPositions[positionId];
                                }
                            });
                        }
                    });
                }

                return { ...currentData, devices: updatedDevices, positions: updatedPositions };
            });
        };
        socket.onerror = (error) => console.error('WebSocket error:', error);
        socket.onclose = (event) => console.log('WebSocket connection closed', event);
    }
}



function updateScatterplotData(positions) {
    scatterplot_data.update(currentData => {
        // Map each incoming position to the required format
        const newData = positions.map(position => ({
            position: [position.longitude, position.latitude],
            size: 5, // Example fixed size, can be adjusted dynamically
            color: [255, 0, 0, 255] // Example fixed color, can be adjusted dynamically
        }));
            console.log("newData",newData);
        // Append new data to the existing scatterplot data
        return [...currentData, ...newData];
    });
}


function extractLatLonPerDevice() {
    const currentLiveData = get(LiveData); // Assume this function retrieves the current LiveData state

    // Initialize or retrieve the existing processed data structure
    let processedData = {}; // This could also be a fetching mechanism if the data is stored elsewhere

    Object.values(currentLiveData.positions).forEach(position => {
        const deviceId = position.deviceId;

        // Check if the device already exists in the processed data
        if (processedData.hasOwnProperty(deviceId)) {
            // Update only the coordinates for existing device IDs
            processedData[deviceId].coordinates = [position.longitude, position.latitude];
        } else {
            // Create new entries for missing device IDs
            processedData[deviceId] = {
                coordinates: [position.longitude, position.latitude],
                icon: 'default', // Adjust as necessary
                size: 5,
                color: [0, 128, 0, 255],
                deviceId: deviceId,
                category: 'default' // This should be dynamically determined as needed
            };
        }
    });

    // Convert the object back to an array for compatibility with visualization libraries if necessary
    const processedDataArray = Object.values(processedData);
    console.log('Processed icon layer data: ', processedDataArray);

    iconLayer_data.set(processedDataArray); // Update the iconLayer_data store with the processed data
}
