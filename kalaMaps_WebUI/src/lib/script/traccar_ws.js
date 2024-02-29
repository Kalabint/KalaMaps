// Imports
import { LiveData, websocket_connection_lost } from '../store.js';


// Variables
let socket = null;
let reconnectAttempts = 0;
let firstAttemptTime = null;


// Functions
export function openTRCWebSocket() {
    if (socket === null || socket.readyState === WebSocket.CLOSED) {
        socket = new WebSocket('wss://trc.example.com/api/socket');
        socket.onopen = onWebSocketOpen;
        socket.onmessage = onWebSocketMessage;
        socket.onerror = onWebSocketError;
        socket.onclose = onWebSocketClose;
    }
}


function onWebSocketOpen() {
    console.log('WebSocket connection opened');
    reconnectAttempts = 0;
    websocket_connection_lost.set(false);

}


function onWebSocketMessage(event) {
    const data = JSON.parse(event.data);
    console.log('WebSocket message received: ', data);

    LiveData.update(currentData => {
        let updatedDevices = { ...currentData.devices };
        let updatedPositions = { ...currentData.positions };

        if (data.devices) {
            data.devices.forEach(device => {
                updatedDevices[device.id] = { ...updatedDevices[device.id], ...device };
            });
        }

        if (data.positions) {
            data.positions.forEach(position => {
                if (updatedDevices[position.deviceId]) {
                    updatedDevices[position.deviceId].positionId = position.id;
                }
                updatedPositions[position.id] = position;
            });
        }

        // Optimized position cleanup to ensure only the latest position for each device is kept
        Object.values(updatedDevices).forEach(device => {
            if (device.positionId) {
                Object.entries(updatedPositions).forEach(([positionId, position]) => {
                    if (position.deviceId === device.id && positionId !== device.positionId) {
                        delete updatedPositions[positionId];
                    }
                });
            }
        });

        return { ...currentData, devices: updatedDevices, positions: updatedPositions };
    });
}



function onWebSocketClose(event) {
    console.log('WebSocket connection closed', event);
    if (!firstAttemptTime) firstAttemptTime = new Date();
    attemptReconnect();
}


function onWebSocketError(error) {
    console.error('WebSocket error:', error);
}


function attemptReconnect() {
    const now = new Date();
    const elapsed = (now - firstAttemptTime) / 1000; // Elapsed time in seconds

    if (elapsed > 1800) { // 30 minutes
        console.log('Reconnection timeout reached. Stopping attempts.');
        websocket_connection_lost.set(true);
        return;
    }

    let reconnectInterval = calculateReconnectInterval(elapsed);
    setTimeout(() => {
        if (!websocket_connection_lost) {
            console.log(`Attempting reconnect after ${reconnectInterval} seconds`);
            openTRCWebSocket();
        }
    }, reconnectInterval * 1000);
}


function calculateReconnectInterval(elapsed) {
    if (elapsed < 30) return 1; // Every 1 second for the first 30 seconds
    if (elapsed < 60) return 2; // Every 2 seconds until 1 minute
    if (elapsed < 300) return 5; // Every 5 seconds until 5 minutes
    if (elapsed < 900) return 10; // Every 10 seconds until 15 minutes
    return 15; // Every 15 seconds until 30 minutes
}

export function manualReconnect() {
    console.log('Manual reconnect initiated');
    firstAttemptTime = new Date(); // Reset the first attempt time
    websocket_connection_lost.set(false); // Reset the connection lost flag
    openTRCWebSocket(); // Attempt to open the WebSocket connection
}