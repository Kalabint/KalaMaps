import { LiveData } from '../store.js'; // Adjust path as necessary
import { writable, derived, get } from 'svelte/store';
import { scatterplot_data, iconLayer_data } from '../DeckGL/kalaMapsConfig.js';
import { updateScatterplotData, extractLatLonPerDevice } from './dataProcessing.js';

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
                    extractLatLonPerDevice();

                }

                return { ...currentData, devices: updatedDevices, positions: updatedPositions };
            });
        };
        socket.onerror = (error) => console.error('WebSocket error:', error);
        socket.onclose = (event) => console.log('WebSocket connection closed', event);
    }
}