// Imports
// import type { LiveDataStore } from '$lib/stores'; // Remove potentially missing type
import { LiveData, websocket_connection_lost } from '$lib/stores';
import { PUBLIC_TRACCAR_BASE_URL } from '$env/static/public'; // Import public env var

// Define interfaces for Traccar data (adjust based on actual structure)
interface TraccarDevice { id: number; positionId?: number; [key: string]: any; }
interface TraccarPosition { id: number; deviceId: number; longitude: number; latitude: number; speed?: number; course?: number; [key: string]: any; }
interface TraccarEvent { id: number; [key: string]: any; }
interface TraccarWSData {
	devices?: TraccarDevice[];
	positions?: TraccarPosition[];
	events?: TraccarEvent[];
}

// Variables
let socket: WebSocket | null = null;
let reconnectAttempts: number = 0;
let firstAttemptTime: Date | null = null;


// Function to construct WebSocket URL - Changed to local SvelteKit endpoint
function getWebSocketUrl(): string | null {
    // Construct URL relative to the current origin
    const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    // Target the SvelteKit backend endpoint responsible for relaying
    const wsUrl = `${wsProtocol}//${window.location.host}/ws/traccar`; 
    console.log('Constructed WebSocket Relay URL:', wsUrl);
    return wsUrl;
}


// Functions
export function openTRCWebSocket(): void {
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


function onWebSocketOpen(): void {
    console.log('WebSocket connection opened');
    reconnectAttempts = 0;
    websocket_connection_lost.set(false);

}


function onWebSocketMessage(event: MessageEvent): void {
    // Removed Raw WS Message logs

    // Check if data is a Blob
    if (event.data instanceof Blob) {
        // Asynchronously read Blob content as text
        event.data.text().then(textData => {
            try {
                const data: TraccarWSData = JSON.parse(textData);
                processParsedData(data);
            } catch (e) {
                console.error("Error parsing Blob text data as JSON:", e, "Data:", textData);
            }
        }).catch(err => {
            console.error("Error reading Blob data as text:", err);
        });
    } else if (typeof event.data === 'string') {
        // Handle string data directly
        try {
            const data: TraccarWSData = JSON.parse(event.data);
            processParsedData(data);
        } catch (e) {
            console.error("Error parsing string data as JSON:", e, "Data:", event.data);
        }
    } else {
        console.warn('Received WebSocket message of unexpected type:', typeof event.data, event.data);
    }
}

// Helper function to process the parsed data (avoids code duplication)
function processParsedData(data: TraccarWSData): void {
    // Removed Processing Parsed Data log
    try {
        LiveData.update((currentData) => {
            // Removed Inside LiveData.update log
            
            // Ensure currentData is initialized properly if it can be null/undefined
            const currentDevices = currentData?.devices ?? {};
            const currentPositions = currentData?.positions ?? {};
            const currentEvents = Array.isArray(currentData?.events) ? currentData.events : [];

            let updatedDevices: Record<number, TraccarDevice> = { ...currentDevices };
            let updatedPositions: Record<number, TraccarPosition> = { ...currentPositions };
            let updatedEvents: TraccarEvent[] = [...currentEvents]; // Ensure it's an array.

            // Update devices
            if (data.devices) {
                data.devices.forEach((device) => {
                    updatedDevices[device.id] = { ...(updatedDevices[device.id] || {}), ...device };
                });
            }

            // Append new events if present
            if (data.events && Array.isArray(data.events)) {
                updatedEvents.push(...data.events);
            }

            // Update positions with a focus on keeping the latest one for each device
            if (data.positions) {
                // Build a map of deviceId to new positions for efficient lookup
                const newPositionsByDevice: Record<number, TraccarPosition[]> = {};
                data.positions.forEach(pos => {
                    if (!newPositionsByDevice[pos.deviceId]) {
                        newPositionsByDevice[pos.deviceId] = [];
                    }
                    newPositionsByDevice[pos.deviceId].push(pos);
                });

                // Filter out old positions for devices that received updates
                updatedPositions = Object.values(updatedPositions).filter(pos => 
                    !newPositionsByDevice[pos.deviceId]
                ).reduce((acc, pos) => {
                    acc[pos.id] = pos;
                    return acc;
                }, {} as Record<number, TraccarPosition>);

                // Add all new positions
                data.positions.forEach((newPosition) => {
                    updatedPositions[newPosition.id] = newPosition;
                    // Update positionId on the device if the device exists
                    if (updatedDevices[newPosition.deviceId]) {
                        updatedDevices[newPosition.deviceId].positionId = newPosition.id;
                    }
                });
            }

            const finalUpdatedState = { ...(currentData || {}), devices: updatedDevices, positions: updatedPositions, events: updatedEvents };
            // Removed Updating LiveData with log
            return finalUpdatedState;
        });
    } catch (updateError) {
        console.error("Error occurred within LiveData.update:", updateError, "Parsed Data was:", JSON.stringify(data));
    }
}


function onWebSocketClose(event: CloseEvent): void {
    console.log('WebSocket connection closed, starting Reconnection Routine...', event);
    if (!firstAttemptTime) firstAttemptTime = new Date();
    // console.log(firstAttemptTime) // Avoid logging Date object directly
    attemptReconnect();
}


function onWebSocketError(error: Event): void {
    console.error('WebSocket error:', error, '. Checking if Reopening is possible...');
    if (socket && socket.readyState === WebSocket.CLOSED) {
        onWebSocketClose(new CloseEvent('errorclose')); // Pass a CloseEvent
    }
}



function attemptReconnect(): void {
    const now = new Date();
    // Ensure firstAttemptTime is a Date before arithmetic
    const elapsed = firstAttemptTime ? (now.getTime() - firstAttemptTime.getTime()) / 1000 : 0; // Elapsed time in seconds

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


function calculateReconnectInterval(elapsed: number): number {
    if (elapsed < 30) return 1; // Every 1 second for the first 30 seconds
    if (elapsed < 60) return 2; // Every 2 seconds until 1 minute
    if (elapsed < 300) return 5; // Every 5 seconds until 5 minutes
    if (elapsed < 900) return 10; // Every 10 seconds until 15 minutes
    return 15; // Every 15 seconds until 30 minutes
}

export function manualReconnect(): void {
    console.log('Manual reconnect initiated');
    firstAttemptTime = new Date(); // Reset the first attempt time
    websocket_connection_lost.set(false); // Reset the connection lost flag
    openTRCWebSocket(); // Attempt to open the WebSocket connection
} 