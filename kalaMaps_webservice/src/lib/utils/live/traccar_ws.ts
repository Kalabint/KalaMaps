// Imports
import {
	LiveData,
	deviceListHint,
	followDevice,
	websocket_connection_lost
} from '$lib/stores/shared';
import { goneDevices } from '$lib/stores/devices';
import type { TraccarDevice, TraccarPosition } from '$lib/stores/shared';
import { deviceRefKey } from '$lib/deviceRef';
import { get } from 'svelte/store';

interface TraccarWSData {
	/** The relay tags every frame with its upstream's server id. */
	serverId?: string;
	devices?: TraccarDevice[];
	positions?: TraccarPosition[];
	/** The relay's hint, with no device data: ask for the list again. */
	devicesChanged?: boolean;
}

// Variables
let socket: WebSocket | null = null;
let firstAttemptTime: Date | null = null;
let gaveUp = false; // reconnect loop exhausted its 30-min window
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let wakeWired = false;
let wanted = false; // a page asked for the socket
let suspended = false; // the session is reported gone

// Function to construct WebSocket URL - Use SvelteKit backend endpoint
function getWebSocketUrl(): string {
	const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
	return `${wsProtocol}//${window.location.host}/ws/traccar`;
}

// Functions
export function openTRCWebSocket(): void {
	wanted = true;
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
	if (suspended) return;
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
 * Opens the socket anew, so that the relay sends every device's newest fix again. The old one
 * is let go unheard: its close is no lost connection, and the new one waits out no backoff.
 */
export function resyncTRCWebSocket(): void {
	if (!socket) return;
	dropSocket();
	openTRCWebSocket();
}

function dropSocket(): void {
	if (!socket) return;
	socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
	socket.close();
	socket = null;
}

/**
 * Closes the socket while the session is reported gone: the relay ends it only at its
 * next re-check, and a page saying so must not go on moving. Nothing opens it until
 * resumeTRCWebSocket.
 */
export function suspendTRCWebSocket(): void {
	if (suspended) return;
	suspended = true;
	if (retryTimer !== null) clearTimeout(retryTimer);
	retryTimer = null;
	if (!socket) return;
	dropSocket();
	websocket_connection_lost.set(true);
}

/** Opens the socket again after suspendTRCWebSocket, when a page had asked for one. */
export function resumeTRCWebSocket(): void {
	if (!suspended) return;
	suspended = false;
	firstAttemptTime = null;
	if (wanted) openTRCWebSocket();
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

/**
 * The one rule between a stored position and another one of a device: the newer
 * fix wins; of one fix time, the live one. Between two live ones the later frame
 * stands: a device whose clock is set back goes on moving.
 */
function outdated(p: TraccarPosition, held: TraccarPosition): boolean {
	if (!p.stored && !held.stored) return false;
	const t = Date.parse(p.fixTime ?? '');
	const was = Date.parse(held.fixTime ?? '');
	return t < was || (t === was && !!p.stored && !held.stored);
}

// Helper function to process the parsed data
function processParsedData(data: TraccarWSData): void {
	if (data.devicesChanged) {
		deviceListHint.update((n) => n + 1);
		return;
	}
	// Without the server a device id cannot be keyed.
	const { serverId } = data;
	if (!serverId) return;
	// The upstream goes on sending a device that is deleted or withdrawn here.
	const gone = get(goneDevices);
	try {
		LiveData.update((currentData) => {
			const currentDevices = currentData?.devices ?? {};
			const currentPositions = currentData?.positions ?? {}; // Keyed by deviceId

			const updatedDevices: Record<string, TraccarDevice> = { ...currentDevices };
			const updatedPositions: Record<string, TraccarPosition> = { ...currentPositions }; // Keyed by deviceRefKey

			if (data.devices) {
				data.devices.forEach((device) => {
					const key = deviceRefKey({ serverId, deviceId: device.id });
					if (gone.has(key)) return;
					updatedDevices[key] = { ...(updatedDevices[key] || {}), ...device, serverId };
				});
			}

			if (data.positions) {
				// A tracker can send several fixes at once: the newest is the device's
				// position, the others ride along for the trail and the follow.
				const byDevice = new Map<string, TraccarPosition[]>();
				for (const position of data.positions) {
					const key = deviceRefKey({ serverId, deviceId: position.deviceId });
					if (gone.has(key)) continue;
					const list = byDevice.get(key);
					if (list) list.push({ ...position, serverId });
					else byDevice.set(key, [{ ...position, serverId }]);
				}
				for (const [key, fixes] of byDevice) {
					fixes.sort((a, b) => Date.parse(a.fixTime ?? '') - Date.parse(b.fixTime ?? ''));
					const newest = fixes[fixes.length - 1];
					const held = updatedPositions[key];
					if (held && outdated(newest, held)) continue;
					updatedPositions[key] = fixes.length > 1 ? { ...newest, fixes } : newest;

					// Update positionId on the corresponding device (if it exists)
					if (updatedDevices[key]) {
						updatedDevices[key].positionId = newest.id;
					}
				}
			}
			// --- End Update positions logic ---

			const finalUpdatedState = {
				...(currentData || {}),
				devices: updatedDevices,
				positions: updatedPositions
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
