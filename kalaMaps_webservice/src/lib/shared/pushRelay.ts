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
import { deviceRefKey } from '../deviceRef.js';

/** A push device's newest stored fix, as read from the DB. */
export interface PushLatestRow {
	serverId: string;
	deviceId: number;
	name: string;
	/** source 'import': tracks from a file */
	imported?: boolean;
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
	/** Calls fn every ms until the returned stop function runs. Default: setInterval. */
	every?: (fn: () => void, ms: number) => () => void;
}

/** How often a socket checks its push devices for going quiet. */
export const PUSH_OFFLINE_CHECK_MS = 60_000;

/**
 * Devices the viewer does not follow reach the socket at most this often, as the
 * newest fix per device. The followed device is sent as each event arrives.
 */
export const PUSH_OTHERS_INTERVAL_MS = 1000;

/** A follow message longer than this many bytes is ignored. */
export const PUSH_FOLLOW_MAX_BYTES = 256;

/**
 * The follow target of a client text frame `{"follow": "<serverId>:<deviceId>" | null}`.
 * undefined = not a follow message (malformed, oversized, wrong type): ignore it.
 */
export function parseFollowMessage(raw: unknown): string | null | undefined {
	if (typeof raw !== 'string' || Buffer.byteLength(raw) > PUSH_FOLLOW_MAX_BYTES) return undefined;
	try {
		const msg: unknown = JSON.parse(raw);
		if (typeof msg !== 'object' || msg === null || !('follow' in msg)) return undefined;
		const f = (msg as { follow: unknown }).follow;
		if (f === null) return null;
		return typeof f === 'string' ? f : undefined;
	} catch {
		return undefined;
	}
}

export interface PushRelay {
	/** A text frame from the client; only a follow message has an effect. Never throws. */
	onClientMessage(raw: unknown): void;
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
	// A fix means the device is online. No name: the client merges device entries,
	// so the name from the initial frame stays.
	const newest = newestFix(positions);
	const devices = [{ id: ev.deviceId, status: 'online', lastUpdate: newest.fixTime }];
	return tagFrame(JSON.stringify({ devices, positions }), ev.serverId);
}

function newestFix(positions: PushPosition[]): PushPosition {
	let best = positions[0];
	for (const p of positions) if (Date.parse(p.fixTime) > Date.parse(best.fixTime)) best = p;
	return best;
}

/**
 * The Traccar `devices` entry of a push device; online while the last fix is recent.
 * Tracks from a file are nobody's live device: neither online nor offline.
 */
export function pushDeviceEntry(row: PushLatestRow, nowMs: number) {
	const fixMs = row.position ? Date.parse(row.position.fixTime) : NaN;
	const online = Number.isFinite(fixMs) && nowMs - fixMs < PUSH_ONLINE_MS;
	return {
		id: row.deviceId,
		name: row.name,
		status: row.imported ? 'unknown' : online ? 'online' : 'offline',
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

function defaultEvery(fn: () => void, ms: number): () => void {
	const h = setInterval(fn, ms);
	return () => clearInterval(h);
}

export function createPushRelay(deps: PushRelayDeps): PushRelay {
	const cache = new Map<string, Promise<Set<number> | null>>();
	let disposed = false;
	const now = () => (deps.now ?? Date.now)();

	// Newest fix time of every push device this socket has sent as online; an entry
	// leaves when its offline frame goes out and returns with the next fix.
	const online = new Map<string, { serverId: string; deviceId: number; fixMs: number }>();
	const track = (serverId: string, deviceId: number, fixTime: string) => {
		const fixMs = Date.parse(fixTime);
		if (!Number.isFinite(fixMs)) return;
		const key = `${serverId}\u0000${deviceId}`;
		const cur = online.get(key);
		if (!cur || fixMs > cur.fixMs) online.set(key, { serverId, deviceId, fixMs });
	};
	const sweep = () => {
		if (disposed) return;
		const t = now();
		for (const [key, d] of online) {
			if (t - d.fixMs < PUSH_ONLINE_MS) continue;
			online.delete(key);
			deps.send(
				tagFrame(JSON.stringify({ devices: [{ id: d.deviceId, status: 'offline' }] }), d.serverId)
			);
		}
	};
	const every = deps.every ?? defaultEvery;
	const stopSweep = every(sweep, PUSH_OFFLINE_CHECK_MS);

	// The device the viewer follows (deviceRefKey) gets every event at once; the rest
	// are held here as the newest in-window fix per device and flushed together.
	let followed: string | null = null;
	const pending = new Map<string, { serverId: string; deviceId: number; fix: PushPosition }>();
	const sendPending = (
		entries: Iterable<{ serverId: string; deviceId: number; fix: PushPosition }>
	) => {
		const byServer = new Map<string, { devices: unknown[]; positions: PushPosition[] }>();
		for (const e of entries) {
			let f = byServer.get(e.serverId);
			if (!f) byServer.set(e.serverId, (f = { devices: [], positions: [] }));
			f.devices.push({ id: e.deviceId, status: 'online', lastUpdate: e.fix.fixTime });
			f.positions.push(e.fix);
		}
		for (const [serverId, f] of byServer) deps.send(tagFrame(JSON.stringify(f), serverId));
	};
	const flush = () => {
		if (disposed || !pending.size) return;
		const w = deps.view();
		const out = [...pending.values()].filter((e) => !w.shareScoped && inWindow(e.fix, w));
		pending.clear();
		sendPending(out);
	};
	const stopFlush = every(flush, PUSH_OTHERS_INTERVAL_MS);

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
				const w = deps.view();
				const frame = pushEventFrame(ev, allowed, w);
				if (frame === null) return;
				const newest = newestFix(ev.positions.filter((p) => inWindow(p, w)));
				track(ev.serverId, ev.deviceId, newest.fixTime);
				const key = deviceRefKey(ev);
				if (key === followed) {
					deps.send(frame);
					return;
				}
				const cur = pending.get(key);
				if (!cur || Date.parse(newest.fixTime) >= Date.parse(cur.fix.fixTime))
					pending.set(key, { serverId: ev.serverId, deviceId: ev.deviceId, fix: newest });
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
		onClientMessage(raw) {
			const f = parseFollowMessage(raw);
			if (f === undefined || disposed || f === followed) return;
			followed = f;
			// A held fix of the newly followed device goes out now, so no older one
			// can overtake the immediate frames that follow.
			const held = f === null ? undefined : pending.get(f);
			if (held) {
				pending.delete(f as string);
				sendPending([held]);
			}
		},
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
			// null = all devices (admin); a server without an entry has no grant.
			const allowedBy = (s: string) =>
				sets.has(s) ? (sets.get(s) as Set<number> | null) : new Set<number>();
			const t = now();
			for (const f of pushInitialFrames(rows, allowedBy, t, deps.view())) deps.send(f);
			for (const r of rows) {
				const a = allowedBy(r.serverId);
				if (
					r.position &&
					!r.imported &&
					(a === null || a.has(r.deviceId)) &&
					t - Date.parse(r.position.fixTime) < PUSH_ONLINE_MS
				)
					track(r.serverId, r.deviceId, r.position.fixTime);
			}
		},
		dispose() {
			disposed = true;
			stopSweep();
			stopFlush();
			pending.clear();
			online.clear();
			unsubscribe();
			cache.clear();
		}
	};
}
