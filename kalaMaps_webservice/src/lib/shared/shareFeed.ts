// The live feed of a share link whose device sends straight to KalaMaps: the push
// relay with one device in its view and every frame cut to the share's form. The
// socket belongs to the link, so no viewer's own rights widen or narrow it.
// Dependency-free like relayFilter.ts (single-file tsc relay build).

import { deviceRefKey } from '../deviceRef.js';
import { createPushRelay, type PushLatestRow, type PushRelayDeps } from './pushRelay.js';
import { filterShareFrame } from './relayFilter.js';
import type { Circle } from './shareRules.js';

/** The cut a socket's frames get: nothing before viewFromMs or past viewToMs. */
export interface ShareView {
	viewFromMs?: number;
	viewToMs?: number;
	speed: boolean;
	/** Positions in here are not sent: the maker's Privacy circle. */
	around?: Circle[];
}

export interface SharePushDeps {
	serverId: string;
	deviceId: number;
	subscribe: PushRelayDeps['subscribe'];
	/** The device's newest stored fix (latestPushPositions). */
	loadLatest: () => Promise<PushLatestRow[]>;
	send: (frame: string) => void;
	/** The window of the link, read for every frame: a re-check can move it. */
	view: () => ShareView;
}

export function createSharePush(deps: SharePushDeps): { start(): Promise<void>; dispose(): void } {
	const { serverId, deviceId } = deps;
	const push = createPushRelay({
		subscribe: deps.subscribe,
		loadAllowed: async (server) => new Set(server === serverId ? [deviceId] : []),
		loadLatest: deps.loadLatest,
		send: (frame) => {
			const { viewFromMs, viewToMs, speed, around } = deps.view();
			const out = filterShareFrame(frame, deviceId, viewToMs, viewFromMs, speed, around);
			if (out !== null) deps.send(out);
		},
		view: () => ({})
	});
	// The one device of the socket: every fix as it arrives.
	push.onClientMessage(JSON.stringify({ follow: deviceRefKey({ serverId, deviceId }) }));
	return { start: () => push.sendInitial(), dispose: () => push.dispose() };
}
