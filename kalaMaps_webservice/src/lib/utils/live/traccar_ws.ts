// Imports
import { LiveData, followDevice, websocket_connection_lost } from '$lib/stores/shared';
import type { TraccarDevice, TraccarPosition, TraccarEvent } from '$lib/stores/shared';
import { deviceRefKey } from '$lib/deviceRef';
import { get } from 'svelte/store';
import { liveServerId } from '$lib/stores/deviceInfo';

interface TraccarWSData {
	/** The relay tags every frame with its upstream's server id. */
	serverId?: string;
	devices?: TraccarDevice[];
	positions?: TraccarPosition[];
	events?: TraccarEvent[];
}

// Variables
let socket: WebSocket | null = null;
let firstAttemptTime: Date | null = null;
let gaveUp = false; // reconnect loop exhausted its 30-min window
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let wakeWired = false;

// Function to construct WebSocket URL - Use SvelteKit backend endpoint
function getWebSocketUrl(): string {
	const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
	return `${wsProtocol}//${window.location.host}/ws/traccar`;
}

// Functions
export function openTRCWebSocket(): void {
	if (!wakeWired) {
		wakeWired = true;
		document.addEventListener('visibilitychange', () => {
			if (document.visibilityState === 'visible') wake();
		});
		window.addEventListener('online', wake);
		// The first call is the current value, which the open handler sends.
		let first = true;
		followDevice.subscribe((key) => {
			if (first) first = false;
			else sendFollow(key);
		});
	}
	if (socket === null || socket.readyState === WebSocket.CLOSED) {
		gaveUp = false;
		// An open now supersedes a reconnect still waiting out its backoff.
		if (retryTimer !== null) clearTimeout(retryTimer);
		retryTimer = null;
		socket = new WebSocket(getWebSocketUrl());
		socket.onopen = onWebSocketOpen;
		socket.onmessage = onWebSocketMessage;
		socket.onerror = onWebSocketError;
		socket.onclose = onWebSocketClose;
	}
}

/**
 * The page showing again or coming online: a socket that closed meanwhile opens
 * now with a fresh 30-min reconnect window, instead of waiting out the backoff
 * or staying shut because the loop gave up while the page was away.
 */
function wake(): void {
	if (!socket || socket.readyState !== WebSocket.CLOSED) return;
	console.log(`WebSocket closed on wake${gaveUp ? ' (reconnect had given up)' : ''}, reopening`);
	firstAttemptTime = null;
	openTRCWebSocket();
}

/**
 * Tell the relay which device is followed: it sends that device's fixes as they
 * arrive and every other push device at a lower rate. The relay forgets it with
 * the socket, so every open sends it again.
 */
function sendFollow(key: string | null): void {
	if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ follow: key }));
}

function onWebSocketOpen(): void {
	console.log('WebSocket connection opened');
	// The store is the live open/closed signal: open = works, closed = issue.
	websocket_connection_lost.set(false);
	firstAttemptTime = null; // next outage gets a fresh 30-min reconnect window
	sendFollow(get(followDevice));
}

function onWebSocketMessage(event: MessageEvent): void {
	// Handle Blob or string data
	if (event.data instanceof Blob) {
		event.data
			.text()
			.then((textData) => {
				try {
					const data: TraccarWSData = JSON.parse(textData);
					processParsedData(data);
				} catch (e) {
					console.error('Error parsing Blob text data as JSON:', e, 'Data:', textData);
				}
			})
			.catch((err) => {
				console.error('Error reading Blob data as text:', err);
			});
	} else if (typeof event.data === 'string') {
		try {
			const data: TraccarWSData = JSON.parse(event.data);
			processParsedData(data);
		} catch (e) {
			console.error('Error parsing string data as JSON:', e, 'Data:', event.data);
		}
	} else {
		console.warn('Received WebSocket message of unexpected type:', typeof event.data, event.data);
	}
}

// Helper function to process the parsed data
function processParsedData(data: TraccarWSData): void {
	// A frame from a relay that predates the tag (rolling restart) belongs to the
	// live Traccar upstream when that is known; without either it cannot be keyed.
	const serverId = data.serverId ?? get(liveServerId);
	if (!serverId) return;
	try {
		LiveData.update((currentData) => {
			const currentDevices = currentData?.devices ?? {};
			const currentPositions = currentData?.positions ?? {}; // Keyed by deviceId
			const currentEvents = Array.isArray(currentData?.events) ? currentData.events : [];

			const updatedDevices: Record<string, TraccarDevice> = { ...currentDevices };
			const updatedPositions: Record<string, TraccarPosition> = { ...currentPositions }; // Keyed by deviceRefKey
			const updatedEvents: TraccarEvent[] = [...currentEvents];

			if (data.devices) {
				data.devices.forEach((device) => {
					const key = deviceRefKey({ serverId, deviceId: device.id });
					updatedDevices[key] = { ...(updatedDevices[key] || {}), ...device, serverId };
				});
			}

			if (data.events && Array.isArray(data.events)) {
				updatedEvents.push(...data.events);
			}

			if (data.positions) {
				data.positions.forEach((newPosition) => {
					// Key by the device's ref, overwriting previous entry for this device
					const key = deviceRefKey({ serverId, deviceId: newPosition.deviceId });
					updatedPositions[key] = { ...newPosition, serverId };

					// Update positionId on the corresponding device (if it exists)
					if (updatedDevices[key]) {
						updatedDevices[key].positionId = newPosition.id;
					}
				});
			}
			// --- End Update positions logic ---

			const finalUpdatedState = {
				...(currentData || {}),
				devices: updatedDevices,
				positions: updatedPositions,
				events: updatedEvents
			};
			return finalUpdatedState;
		});
	} catch (updateError) {
		console.error('Error updating LiveData:', updateError, 'Parsed Data was:', data);
	}
}

function onWebSocketClose(event?: CloseEvent): void {
	websocket_connection_lost.set(true);
	// 1008: the relay ended the socket because the session behind it is no longer
	// valid. A reconnect would be refused, so stop, and ask the API once: its 401
	// raises the "session expired" notice (see $lib/notices/install).
	if (event?.code === 1008) {
		console.log('WebSocket closed by the server: session no longer valid');
		gaveUp = true;
		void fetch('/api/devices').catch(() => {});
		return;
	}
	// Logged once per outage: each failed reconnect closes again.
	if (!firstAttemptTime) {
		console.log('WebSocket connection lost, reconnecting');
		firstAttemptTime = new Date();
	}
	attemptReconnect();
}

function onWebSocketError(): void {
	// A failed connect fires error then close; the close starts the reconnect.
	if (socket && socket.readyState === WebSocket.CLOSED) {
		onWebSocketClose();
	}
}

function attemptReconnect(): void {
	const now = new Date();
	const elapsed = firstAttemptTime ? (now.getTime() - firstAttemptTime.getTime()) / 1000 : 0;

	if (elapsed > 1800) {
		// 30 minutes
		console.log('Reconnection timeout reached. Stopping attempts.');
		gaveUp = true;
		return;
	}

	const reconnectInterval = calculateReconnectInterval(elapsed);
	// error and close both land here for one failed connect: one retry, not two.
	if (retryTimer !== null) clearTimeout(retryTimer);
	retryTimer = setTimeout(() => {
		retryTimer = null;
		if (!gaveUp) openTRCWebSocket();
	}, reconnectInterval * 1000);
}

function calculateReconnectInterval(elapsed: number): number {
	if (elapsed < 30) return 1;
	if (elapsed < 60) return 2;
	if (elapsed < 300) return 5;
	if (elapsed < 900) return 10;
	return 15;
}
