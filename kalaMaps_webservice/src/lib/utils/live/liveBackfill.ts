/**
 * The live pages' reader of /api/live-bridge: the window on load, then the
 * fixes the page missed while it was away.
 *
 * The socket (traccar_ws.ts) carries fixes only while it is open and the page
 * runs. A screen going off, a dropped network or a reconnect loses every fix
 * sent in between; the reconnect keyframe brings each device's latest only. So a
 * gap opens on a socket loss, a hidden page or going offline, at the newest fix
 * the socket had delivered, and on the socket opening again, the page showing
 * again or coming online the fixes since then are fetched.
 *
 * Each answer is published as one batch: liveBridge for the fly-by pages,
 * seedTrail for the map's trail. Never LiveData: a bridged fix could clobber a
 * newer live one there.
 */
import { get } from 'svelte/store';
import {
	LiveData,
	liveBridge,
	websocket_connection_lost,
	type BridgeFix
} from '$lib/stores/shared';
import { liveServerId } from '$lib/stores/deviceInfo';
import { seedTrail } from './dataProcessing';
import { expectMotions, fillMotion } from '$lib/utils/follow/liveMotion';
import { deviceRefKey } from '$lib/deviceRef';

/**
 * Asked for again before a gap's start: a fix stamped before the newest one the
 * socket delivered can still arrive after it (another device's, a late upload).
 * Every consumer drops the repeats.
 */
export const OVERLAP_MS = 60_000;

/** The newest of some fix times, epoch ms; null when none parses. */
function newestOf(fixes: Iterable<{ fixTime?: string }>): number | null {
	let newest = -Infinity;
	for (const p of fixes) {
		const t = p.fixTime ? Date.parse(p.fixTime) : NaN;
		if (t > newest) newest = t;
	}
	return Number.isFinite(newest) ? newest : null;
}

/** The newest fixTime the socket has delivered, over all devices; null before the first. */
export const newestHeld = (): number | null =>
	newestOf(Object.values(get(LiveData).positions ?? {}));

/**
 * One /api/live-bridge answer, its fixes under their server; throws when there is
 * none. Also the fly-by feed's read for its one device.
 */
export async function fetchBridge(
	query: string,
	signal: AbortSignal
): Promise<{ positions: BridgeFix[] }> {
	const res = await fetch(`/api/live-bridge${query}`, { signal });
	if (!res.ok) throw new Error(`HTTP ${res.status}`);
	// Fixes carry bare device ids of the one upstream the answer names, a fix from
	// another server (a push device) its own serverId.
	const body = (await res.json()) as {
		serverId?: string | null;
		positions?: (Omit<BridgeFix, 'serverId'> & { serverId?: string })[];
	};
	const serverId = body.serverId ?? get(liveServerId);
	const positions: BridgeFix[] = (body.positions ?? []).flatMap((p) => {
		const own = p.serverId ?? serverId;
		return own ? [{ ...p, serverId: own }] : [];
	});
	return { positions };
}

function byDevice(positions: BridgeFix[]): Map<string, BridgeFix[]> {
	const out = new Map<string, BridgeFix[]>();
	for (const p of positions) {
		const key = deviceRefKey(p);
		const own = out.get(key);
		if (own) own.push(p);
		else out.set(key, [p]);
	}
	return out;
}

/**
 * Fetches the load window now and every gap after; returns the stop. One request
 * in flight at a time: a recovery while one runs asks again once it lands, from
 * the earliest start still missing.
 */
export function startLiveBackfill(): () => void {
	/** Start of the stretch not yet asked for, epoch ms; null when nothing is missing. */
	let since: number | null = null;
	let busy = false;
	let again = false;
	let lost = false;
	const ctl = new AbortController();

	const gap = () => {
		if (since === null) since = newestHeld() ?? Date.now();
	};
	const missing = (t: number) => {
		since = since === null ? t : Math.min(since, t);
	};
	const recover = () => {
		if (since === null || ctl.signal.aborted) return;
		if (busy) again = true;
		else void ask(since);
	};

	/** `from` null: the server's default window, the load seed. */
	async function ask(from: number | null): Promise<void> {
		busy = true;
		if (from !== null) {
			since = null;
			expectMotions();
		}
		const query = from === null ? '' : `?from=${Math.floor(from - OVERLAP_MS)}`;
		try {
			const { positions } = await fetchBridge(query, ctl.signal);
			liveBridge.set({ seq: get(liveBridge).seq + 1, positions });
			seedTrail(positions);
			// The way the icons have still to run.
			for (const [key, own] of byDevice(positions)) fillMotion(key, own);
			if (from !== null) {
				console.log(
					`[liveBackfill] ${positions.length} fixes since ${new Date(from).toISOString()}`
				);
				// The socket is still down: what is sent from here on only a fetch brings.
				if (get(websocket_connection_lost)) missing(newestOf(positions) ?? from);
			}
		} catch {
			if (from !== null && !ctl.signal.aborted) missing(from);
		} finally {
			busy = false;
			if (again) {
				again = false;
				recover();
			}
		}
	}

	const onVisibility = () => (document.visibilityState === 'hidden' ? gap() : recover());

	void ask(null);
	const unsubscribe = websocket_connection_lost.subscribe((now) => {
		if (now && !lost) gap();
		else if (!now && lost) recover();
		lost = now;
	});
	document.addEventListener('visibilitychange', onVisibility);
	window.addEventListener('offline', gap);
	window.addEventListener('online', recover);

	return () => {
		ctl.abort();
		unsubscribe();
		document.removeEventListener('visibilitychange', onVisibility);
		window.removeEventListener('offline', gap);
		window.removeEventListener('online', recover);
	};
}
