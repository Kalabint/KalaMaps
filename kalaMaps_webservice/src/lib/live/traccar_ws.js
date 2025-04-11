// Imports
import { LiveData, websocket_connection_lost } from '$lib/stores';
import { PUBLIC_TRACCAR_BASE_URL } from '$env/static/public'; // Import public env var


// Variables
let socket = null;
let reconnectAttempts = 0;
let firstAttemptTime = null;


// Function to construct WebSocket URL
function getWebSocketUrl() {
    if (!PUBLIC_TRACCAR_BASE_URL) {
        console.error("PUBLIC_TRACCAR_BASE_URL environment variable is not set!");
        return null;
    }
    try {
        const url = new URL(PUBLIC_TRACCAR_BASE_URL);
        const wsProtocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
        // Append /api/socket to the base URL path
        const wsUrl = `${wsProtocol}//${url.host}${url.pathname.replace(/\/$/, '')}/api/socket`;
        console.log('Constructed WebSocket URL:', wsUrl);
        return wsUrl;
    } catch (e) {
        console.error("Error constructing WebSocket URL from:", PUBLIC_TRACCAR_BASE_URL, e);
        return null;
    }
}


// Functions
export function openTRCWebSocket() {
    const wsUrl = getWebSocketUrl();
    if (!wsUrl) {
        websocket_connection_lost.set(true); // Cannot connect without URL
        return;
    }

    if (socket === null || socket.readyState === WebSocket.CLOSED) {
        console.log('Attempting to open WebSocket to:', wsUrl);
        socket = new WebSocket(wsUrl);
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

    LiveData.update(currentData => {
        let updatedDevices = { ...currentData.devices };
        let updatedPositions = { ...currentData.positions };
        let updatedEvents = Array.isArray(currentData.events) ? [...currentData.events] : []; // Ensure it's an array.

        // Update devices
        if (data.devices) {
            data.devices.forEach(device => {
                updatedDevices[device.id] = { ...updatedDevices[device.id], ...device };
            });
        }

        // Append new events if present
        if (data.events && Array.isArray(data.events)) {
            updatedEvents.push(...data.events); // Simpler append operation
        }

        // Update positions with a focus on keeping the latest one for each device
        if (data.positions) {
            // First, clear existing positions for devices getting updates
            data.positions.forEach(newPosition => {
                Object.keys(updatedPositions).forEach(positionId => {
                    if (updatedPositions[positionId].deviceId === newPosition.deviceId) {
                        delete updatedPositions[positionId]; // Remove old positions for the device
                    }
                });
            });

            // Then, add new positions
            data.positions.forEach(newPosition => {
                updatedPositions[newPosition.id] = newPosition;
                if (updatedDevices[newPosition.deviceId]) {
                    updatedDevices[newPosition.deviceId].positionId = newPosition.id;
                }
            });
        }

        return { ...currentData, devices: updatedDevices, positions: updatedPositions, events: updatedEvents };
    });
}




function onWebSocketClose(event) {
    console.log('WebSocket connection closed, starting Reconnection Routine...', event);
    if (!firstAttemptTime) firstAttemptTime = new Date();
    console.log(firstAttemptTime)
    attemptReconnect();
}


function onWebSocketError(error) {
    console.error('WebSocket error:', error, '. Checking if Reopening is possible...');
    if (socket.readyState === WebSocket.CLOSED) {
        onWebSocketClose();
    }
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
        let connectionLost = false;
        const unsubscribe = websocket_connection_lost.subscribe(value => {
            connectionLost = value;
        });
        unsubscribe(); // Immediately unsubscribe after getting the current value
    
        if (!connectionLost) {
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