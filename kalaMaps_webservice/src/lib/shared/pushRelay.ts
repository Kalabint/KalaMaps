// Live feed of push devices (OsmAnd receiver) for one session socket of the WS relay.
// Dependency-free like relayFilter.ts: the relay is a bare single-file tsc build and
// the logic is unit-tested with injected deps (bus, authorisation, DB read, send).
//
// Authorisation: push devices have no upstream, so there is no service-token feed to
// filter. Each event is checked against the viewer's km_device_access set for the
// event's server_id (admin = all). Sets are cached per server for the life of the
// socket and reloaded by refresh(), which the relay calls at every socket re-check:
// a revoked grant stops delivery within one re-check interval.

import { tagFrame } from './relayFilter.js';
import type { PushEvent, PushPosition } from './pushBus.js';

/** A push device's newest stored fix, as read from the DB. */
export interface PushLatestRow {
	serverId: string;
	deviceId: number;
	name: string;
	/** null = the device has no stored fix yet */
	position: PushPosition | null;
}

/** A device is online while its last fix is younger than this. */
export const PUSH_ONLINE_MS = 5 * 60_000;

export interface PushWindow {
	viewToMs?: number;
	viewFromMs?: number;
	/** A share link narrowed this socket to one Traccar device: no push feed. */
	shareScoped: boolean;
}

export interface PushRelayDeps {
	subscribe: (listener: (ev: PushEvent) => void) => () => void;
	/** Device ids the viewer may see on a server; null = all (admin). */
	loadAllowed: (serverId: string) => Promise<Set<number> | null>;
	/** Newest fix of every enabled push device (all servers). */
	loadLatest: () => Promise<PushLatestRow[]>;
	send: (frame: string) => void;
	view: () => PushWindow;
	now?: () => number;
}

export interface PushRelay {
	/** Reload every cached allowed set (call from the socket's re-check). */
	refresh(): Promise<void>;
	/** One frame per server with the visible devices and their newest fix. */
	sendInitial(): Promise<void>;
	dispose(): void;
}

function inWindow(p: PushPosition, w: PushWindow): boolean {
	if (w.viewToMs === undefined && w.viewFromMs === undefined) return true;
	const ft = Date.parse(p.fixTime);
	if (!Number.isFinite(ft)) return false;
	if (w.viewToMs !== undefined && ft > w.viewToMs) return false;
	if (w.viewFromMs !== undefined && ft < w.viewFromMs) return false;
	return true;
}

/** The tagged frame for one event, or null when this viewer sees nothing of it. */
export function pushEventFrame(
	ev: PushEvent,
	allowed: Set<number> | null,
	w: PushWindow = { shareScoped: false }
): string | null {
	if (w.shareScoped) return null;
	if (allowed !== null && !allowed.has(ev.deviceId)) return null;
	const positions = ev.positions.filter((p) => inWindow(p, w));
	if (!positions.length) return null;
	return tagFrame(JSON.stringify({ positions }), ev.serverId);
}

/** The Traccar `devices` entry of a push device; online while the last fix is recent. */
export function pushDeviceEntry(row: PushLatestRow, nowMs: number) {
	const fixMs = row.position ? Date.parse(row.position.fixTime) : NaN;
	const online = Number.isFinite(fixMs) && nowMs - fixMs < PUSH_ONLINE_MS;
	return {
		id: row.deviceId,
		name: row.name,
		status: online ? 'online' : 'offline',
		lastUpdate: row.position ? row.position.fixTime : null
	};
}

/** Initial frames per server, filtered to what each server's allowed set permits. */
export function pushInitialFrames(
	rows: PushLatestRow[],
	allowedBy: (serverId: string) => Set<number> | null,
	nowMs: number,
	w: PushWindow = { shareScoped: false }
): string[] {
	if (w.shareScoped) return [];
	const byServer = new Map<string, PushLatestRow[]>();
	for (const r of rows) {
		const allowed = allowedBy(r.serverId);
		if (allowed !== null && !allowed.has(r.deviceId)) continue;
		let list = byServer.get(r.serverId);
		if (!list) byServer.set(r.serverId, (list = []));
		list.push(r);
	}
	const out: string[] = [];
	for (const [serverId, list] of byServer) {
		const devices = list.map((r) => pushDeviceEntry(r, nowMs));
		const positions = list
			.map((r) => r.position)
			.filter((p): p is PushPosition => p !== null && inWindow(p, w));
		out.push(tagFrame(JSON.stringify({ devices, positions }), serverId));
	}
	return out;
}

export function createPushRelay(deps: PushRelayDeps): PushRelay {
	const cache = new Map<string, Promise<Set<number> | null>>();
	let disposed = false;

	const allowedFor = (serverId: string): Promise<Set<number> | null> => {
		let p = cache.get(serverId);
		if (!p) {
			p = deps.loadAllowed(serverId);
			cache.set(serverId, p);
			// A failed load is not cached: the next event tries again.
			p.catch(() => {
				if (cache.get(serverId) === p) cache.delete(serverId);
			});
		}
		return p;
	};

	const unsubscribe = deps.subscribe((ev) => {
		void (async () => {
			try {
				const allowed = await allowedFor(ev.serverId);
				if (disposed) return;
				const frame = pushEventFrame(ev, allowed, deps.view());
				if (frame !== null) deps.send(frame);
			} catch (err) {
				// Authorisation unknown: deny this event, never send unchecked.
				console.error(
					'WSS: push event dropped (authorisation lookup failed):',
					err instanceof Error ? err.message : String(err)
				);
			}
		})();
	});

	return {
		async refresh() {
			for (const serverId of [...cache.keys()]) {
				try {
					const fresh = await deps.loadAllowed(serverId);
					if (!disposed) cache.set(serverId, Promise.resolve(fresh));
				} catch (err) {
					// Database unreachable: keep the old set until the next re-check.
					console.error(
						'WSS: push authorisation refresh failed:',
						err instanceof Error ? err.message : String(err)
					);
				}
			}
		},
		async sendInitial() {
			if (deps.view().shareScoped) return;
			const rows = await deps.loadLatest();
			const servers = [...new Set(rows.map((r) => r.serverId))];
			const sets = new Map<string, Set<number> | null>();
			for (const s of servers) sets.set(s, await allowedFor(s));
			if (disposed) return;
			const now = (deps.now ?? Date.now)();
			for (const f of pushInitialFrames(rows, (s) => sets.get(s) ?? new Set(), now, deps.view()))
				deps.send(f);
		},
		dispose() {
			disposed = true;
			unsubscribe();
			cache.clear();
		}
	};
}
