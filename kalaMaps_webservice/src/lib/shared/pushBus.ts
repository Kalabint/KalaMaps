// In-process bus from the push-device receivers (OsmAnd) to the WebSocket relay.
// The receiver (SvelteKit handler, vite bundle) and the relay (src/server.ts, its own
// tsc compile) are separate bundles of one Node process, so the one EventEmitter lives
// on globalThis under a registry symbol; whichever side touches it first creates it.
// Dependency-free like the other relay modules (the relay is a bare single-file tsc build).

import { EventEmitter } from 'node:events';

/** globalThis key of the shared emitter (Symbol.for: identical in both bundles). */
export const PUSH_BUS_KEY = Symbol.for('kalamaps.pushPositionBus');
const EVENT = 'positions';

/** A stored push fix in Traccar's position shape; speed in knots as stored. */
export interface PushPosition {
	id: number;
	deviceId: number;
	fixTime: string;
	deviceTime: string;
	/** When it was received; absent on a fix from the archive. */
	serverTime?: string;
	latitude: number;
	longitude: number;
	speed: number | null;
	course: number | null;
	altitude: number | null;
	accuracy: number | null;
	attributes: Record<string, unknown>;
	valid: boolean;
	/** The last known place of a device this feed does not come from. */
	stored?: boolean;
}

/** One committed request: every fix it stored for one device. */
export interface PushEvent {
	serverId: string;
	deviceId: number;
	positions: PushPosition[];
}

function bus(): EventEmitter {
	const g = globalThis as Record<symbol, unknown>;
	let b = g[PUSH_BUS_KEY] as EventEmitter | undefined;
	if (!b) {
		b = new EventEmitter();
		b.setMaxListeners(0); // one listener per open session socket
		g[PUSH_BUS_KEY] = b;
	}
	return b;
}

/** Emit one event; a no-op when nothing listens. A throwing listener never reaches the caller. */
export function publishPush(ev: PushEvent): void {
	const b = bus();
	for (const fn of b.listeners(EVENT) as Array<(e: PushEvent) => void>) {
		try {
			fn(ev);
		} catch (err) {
			console.error('push bus listener failed:', err instanceof Error ? err.message : String(err));
		}
	}
}

/** Listen for events; returns the unsubscribe function. */
export function subscribePush(listener: (ev: PushEvent) => void): () => void {
	const b = bus();
	b.on(EVENT, listener);
	return () => {
		b.off(EVENT, listener);
	};
}

const LIST_EVENT = 'list';

/** Devices or the rights to them changed: open session sockets hint at it. */
export function publishListChange(): void {
	bus().emit(LIST_EVENT);
}

/** Returns the unsubscribe function. */
export function subscribeListChange(listener: () => void): () => void {
	bus().on(LIST_EVENT, listener);
	return () => {
		bus().off(LIST_EVENT, listener);
	};
}
