// In-process notice from the web app to the WS relay that a link may have ended:
// an open share socket checks at once instead of at its next re-check. The same
// two-bundles-one-process case as pushBus.ts, and like it dependency-free.

import { EventEmitter } from 'node:events';

const KEY = Symbol.for('kalamaps.shareChangeBus');
const EVENT = 'change';

function bus(): EventEmitter {
	const g = globalThis as Record<symbol, unknown>;
	let b = g[KEY] as EventEmitter | undefined;
	if (!b) {
		b = new EventEmitter();
		b.setMaxListeners(0); // one listener per open share socket
		g[KEY] = b;
	}
	return b;
}

/** Links, or the rights behind them, changed. */
export function publishShareChange(): void {
	bus().emit(EVENT);
}

/** Returns the unsubscribe function. */
export function subscribeShareChange(listener: () => void): () => void {
	bus().on(EVENT, listener);
	return () => {
		bus().off(EVENT, listener);
	};
}
