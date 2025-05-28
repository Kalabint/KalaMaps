// Imports
import { LiveData, websocket_connection_lost } from '$lib/stores/shared';
import { get } from 'svelte/store'; // Added get for potential use

// Define interfaces for Traccar data (Ensure these match your actual data)
interface TraccarDevice { id: number; positionId?: number; [key: string]: any; }
interface TraccarPosition { id: number; deviceId: number; longitude: number; latitude: number; fixTime?: string; speed?: number; course?: number; [key: string]: any; }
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

// Function to construct WebSocket URL - Use SvelteKit backend endpoint
function getWebSocketUrl(): string {
    const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${wsProtocol}//${window.location.host}/ws/traccar`; 
    console.log('Constructed WebSocket Relay URL:', wsUrl);
    return wsUrl;
}

// Functions
export function openTRCWebSocket(): void {
    const wsUrl = getWebSocketUrl();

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
    // Handle Blob or string data
    if (event.data instanceof Blob) {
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

// Helper function to process the parsed data
function processParsedData(data: TraccarWSData): void {
    try {
        LiveData.update((currentData) => {
            const currentDevices = currentData?.devices ?? {};
            const currentPositions = currentData?.positions ?? {}; // Keyed by deviceId
            const currentEvents = Array.isArray(currentData?.events) ? currentData.events : [];

            let updatedDevices: Record<number, TraccarDevice> = { ...currentDevices };
            let updatedPositions: Record<number, TraccarPosition> = { ...currentPositions }; // Keyed by deviceId
            let updatedEvents: TraccarEvent[] = [...currentEvents];

            if (data.devices) {
                data.devices.forEach((device) => {
                    updatedDevices[device.id] = { ...(updatedDevices[device.id] || {}), ...device };
                });
            }

            if (data.events && Array.isArray(data.events)) {
                updatedEvents.push(...data.events);
            }

            if (data.positions) {
                data.positions.forEach((newPosition) => {
                    // Use deviceId as the key, overwriting previous entry for this device
                    updatedPositions[newPosition.deviceId] = newPosition;
                    
                    // Update positionId on the corresponding device (if it exists)
                    if (updatedDevices[newPosition.deviceId]) {
                        updatedDevices[newPosition.deviceId].positionId = newPosition.id; 
                    }
                });
            }
            // --- End Update positions logic ---

            const finalUpdatedState = { ...(currentData || {}), devices: updatedDevices, positions: updatedPositions, events: updatedEvents };
            return finalUpdatedState;
        });
    } catch (updateError) {
        console.error('Error updating LiveData:', updateError, "Parsed Data was:", data);
    }
}

function onWebSocketClose(event: CloseEvent): void {
    console.log('WebSocket connection closed, starting Reconnection Routine...', event);
    if (!firstAttemptTime) firstAttemptTime = new Date();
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
    const elapsed = firstAttemptTime ? (now.getTime() - firstAttemptTime.getTime()) / 1000 : 0;

    if (elapsed > 1800) { // 30 minutes
        console.log('Reconnection timeout reached. Stopping attempts.');
        websocket_connection_lost.set(true);
        return;
    }

    let reconnectInterval = calculateReconnectInterval(elapsed);
    setTimeout(() => {
        let connectionLost = get(websocket_connection_lost); // Check current store value
        if (!connectionLost) {
            console.log(`Attempting reconnect after ${reconnectInterval} seconds`);
            openTRCWebSocket();
        }
    }, reconnectInterval * 1000);
}

function calculateReconnectInterval(elapsed: number): number {
    if (elapsed < 30) return 1;
    if (elapsed < 60) return 2;
    if (elapsed < 300) return 5;
    if (elapsed < 900) return 10;
    return 15;
}

export function manualReconnect(): void {
    console.log('Manual reconnect initiated');
    firstAttemptTime = new Date();
    websocket_connection_lost.set(false);
    openTRCWebSocket();
} 