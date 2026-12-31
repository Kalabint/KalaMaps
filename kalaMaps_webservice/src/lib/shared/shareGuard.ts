// What an open share socket may still send (docs/design/sharing.md): the cut of
// its frames from the link as it is now, and its end once the link is over. Used by
// the raw-node WS relay, so dependency-free like the other relay modules.

import { CLOSE_UNAUTHORISED, recheckSocket, type RecheckSocket } from './relayRecheck.js';
import { subscribeShareChange } from './shareBus.js';
import type { ShareView } from './shareFeed.js';
import type { ShareShows } from './shareRules.js';

const OPEN = 1;

/** The link as shareTokenDevice reads it. */
export interface GuardedLink {
	deviceId: number;
	serverId: string | null;
	viewFrom: Date;
	viewTo: Date | null;
	secretHash: string | null;
	shows: ShareShows;
	/** Whose place names the page shows; null = none. */
	placesUserId?: number | null;
	endsAt: Date | null;
}

/** Told to an open page when what it shows was switched: it reads the link anew. */
const CHANGED_FRAME = JSON.stringify({ changed: true });

const switches = (link: GuardedLink) => JSON.stringify([link.shows, link.placesUserId ?? null]);

export interface ShareGuardDeps {
	/** The link now; null = over. */
	reload(): Promise<GuardedLink | null>;
	/** Whether the upgrade's unlock cookie still opens the link. */
	unlocked(secretHash: string | null): boolean;
	/** Whether what feeds the socket is no longer the link's device's way here. */
	upstreamChanged(link: GuardedLink): Promise<boolean>;
}

/**
 * The cut a link's frames get: [view_from … view_to]. The floor also drops Traccar's
 * last-known position (pushed on subscribe) from before the window.
 */
export function shareView(link: GuardedLink): ShareView {
	return {
		viewFromMs: link.viewFrom.getTime(),
		viewToMs: link.viewTo?.getTime(),
		speed: link.shows.speed
	};
}

/**
 * Watch `ws` for as long as it is open; `send` passes a frame on only while the
 * link is known to stand. The link can be revoked, expire or get another window
 * while the socket is open, and its maker can lose the device.
 */
export function guardShareSocket(
	ws: RecheckSocket & { send(data: string): void },
	link: GuardedLink,
	view: ShareView,
	deps: ShareGuardDeps
): { send(frame: string): void } {
	// Changes heard of, and how many the last check that went through had seen: while
	// they differ nothing goes out. Kept by the check itself, so that any later one
	// (the periodic one after a database hiccup) opens the gate again.
	let changes = 0;
	let checked = 0;
	let shown = switches(link);
	// The link's own end, to the second; set anew after every check, as the link then is.
	let dueAt: ReturnType<typeof setTimeout> | undefined;
	const setDue = (endsAt: Date | null) => {
		clearTimeout(dueAt);
		if (!endsAt || ws.readyState !== OPEN) return;
		// Not under a second: the database, whose clock decides, may run behind this one.
		const wait = Math.max(endsAt.getTime() - Date.now() + 200, 1000);
		dueAt = setTimeout(
			() => {
				changes++;
				void check();
			},
			Math.min(wait, 2 ** 31 - 1)
		);
	};
	const check = recheckSocket(ws, async () => {
		const change = changes;
		const now = await deps.reload();
		// Or its secret was changed or cleared: this socket's unlock cookie is stale.
		if (!now || !deps.unlocked(now.secretHash))
			return { code: CLOSE_UNAUTHORISED, reason: 'Share link no longer valid' };
		if (await deps.upstreamChanged(now)) return { code: 1012, reason: 'Upstream changed' };
		Object.assign(view, shareView(now));
		checked = Math.max(checked, change);
		if (switches(now) !== shown && ws.readyState === OPEN) ws.send(CHANGED_FRAME);
		shown = switches(now);
		setDue(now.endsAt);
		return null;
	});
	const unsubscribe = subscribeShareChange(() => {
		changes++;
		void check();
	});
	setDue(link.endsAt);
	ws.on('close', () => {
		unsubscribe();
		clearTimeout(dueAt);
	});
	return {
		send(frame) {
			if (checked === changes && ws.readyState === OPEN) ws.send(frame);
		}
	};
}
