// Pure frame-filtering for the WS relay (src/server.ts). Kept dependency-free
// (no $lib / $env / pg) so the single-file tsc relay build can import it AND a
// vitest unit test can exercise it directly. This is the access-control boundary
// on the live feed: with a shared service token upstream, the relay must strip
// every device the viewer is not allowed to see before forwarding.

import { DEVICE_FIELDS } from './deviceFields.js';

export interface TraccarFrame {
	devices?: Array<{ id?: unknown }>;
	positions?: Array<{ deviceId?: unknown; fixTime?: unknown }>;
	events?: Array<{ deviceId?: unknown }>;
}

/** A device entry without what KalaMaps keeps itself: the device list has it, not the feed. */
function withoutDetails<T extends object>(device: T): T {
	const out = { ...device } as Record<string, unknown>;
	for (const f of DEVICE_FIELDS) delete out[f.key];
	return out as T;
}

/** The admin's frame: only one with device entries is parsed. */
function withoutDeviceDetails(raw: string): string | null {
	if (!raw.includes('"devices"')) return raw;
	try {
		const data = JSON.parse(raw) as TraccarFrame;
		if (Array.isArray(data.devices)) data.devices = data.devices.map(withoutDetails);
		return JSON.stringify(data);
	} catch {
		return null;
	}
}

/**
 * Filter one live Traccar frame to the ids the viewer may see.
 *   allowed === null  -> admin/all: forward the frame, device details taken out.
 *   allowed is a Set  -> keep only devices (by id) / positions & events (by
 *                        deviceId) in the set.
 * Returns the JSON string to forward, or null when nothing in the frame is
 * visible to this viewer (caller sends nothing) or the input is not valid JSON.
 */
export function filterFrame(
	raw: string,
	allowed: Set<number> | null,
	maxFixTimeMs?: number,
	minFixTimeMs?: number
): string | null {
	// `maxFixTimeMs`/`minFixTimeMs` clamp a windowed share's live feed to its
	// [view_from … view_to]: a position whose fixTime is past view_to OR before
	// view_from is dropped. The lower bound closes the leak where Traccar pushes a
	// device's last-known position (from before view_from, e.g. on subscribe) into a
	// fresh share. Existing callers pass both undefined → unchanged behaviour.
	if (allowed === null) return withoutDeviceDetails(raw);
	let data: TraccarFrame;
	try {
		data = JSON.parse(raw);
	} catch {
		return null;
	}
	const out: TraccarFrame = {};
	let any = false;
	const idOf = (x: unknown, key: string): number => Number((x as Record<string, unknown>)?.[key]);

	if (Array.isArray(data.devices)) {
		const d = data.devices.filter((x) => allowed.has(idOf(x, 'id')));
		if (d.length) {
			out.devices = d.map(withoutDetails);
			any = true;
		}
	}
	if (Array.isArray(data.positions)) {
		const p = data.positions.filter((x) => {
			if (!allowed.has(idOf(x, 'deviceId'))) return false;
			if (maxFixTimeMs !== undefined || minFixTimeMs !== undefined) {
				const ft = Date.parse(String((x as Record<string, unknown>).fixTime ?? ''));
				if (!Number.isFinite(ft)) return false;
				if (maxFixTimeMs !== undefined && ft > maxFixTimeMs) return false;
				if (minFixTimeMs !== undefined && ft < minFixTimeMs) return false;
			}
			return true;
		});
		if (p.length) {
			out.positions = p;
			any = true;
		}
	}
	if (Array.isArray(data.events)) {
		const e = data.events.filter((x) => allowed.has(idOf(x, 'deviceId')));
		if (e.length) {
			out.events = e;
			any = true;
		}
	}
	return any ? JSON.stringify(out) : null;
}

/**
 * Tag a forwarded frame with the upstream's server id: `{"serverId":"…", ...frame}`.
 * A device id is unique only within one server, so the client keys by (serverId,
 * deviceId). A frame that is a JSON object (starts with `{`) is tagged by string
 * splice, so an admin's unparsed fast path stays unparsed; anything else is parsed
 * once and tagged if it turns out to be an object, else forwarded unchanged.
 */
export function tagFrame(raw: string, serverId: string): string {
	const tag = `"serverId":${JSON.stringify(serverId)}`;
	if (raw.startsWith('{')) {
		const rest = raw.slice(1);
		return /^\s*\}/.test(rest) ? `{${tag}${rest}` : `{${tag},${rest}`;
	}
	try {
		const data: unknown = JSON.parse(raw);
		if (data !== null && typeof data === 'object' && !Array.isArray(data)) {
			return JSON.stringify({ serverId, ...(data as Record<string, unknown>) });
		}
	} catch {
		// not JSON: forward as received
	}
	return raw;
}

const SHARE_POSITION_KEYS = [
	'fixTime',
	'latitude',
	'longitude',
	'speed',
	'course',
	'altitude'
] as const;

/**
 * Frame for a trip-share viewer: the minimum needed to extend the drawn track.
 * Only positions of the share's device inside the [minFixTimeMs, maxFixTimeMs]
 * window (the same clamp as filterFrame, which owns it), each projected to
 * fixTime/latitude/longitude/speed/course/altitude. No devices, events or ids
 * leave the relay; speed only when the link shows it. A key absent in the source stays absent. Returns null when no
 * position survives or the input is not valid JSON.
 */
export function filterShareFrame(
	raw: string,
	deviceId: number,
	maxFixTimeMs?: number,
	minFixTimeMs?: number,
	showSpeed: boolean = true
): string | null {
	const clamped = filterFrame(raw, new Set([deviceId]), maxFixTimeMs, minFixTimeMs);
	if (clamped === null) return null;
	const positions = (JSON.parse(clamped) as TraccarFrame).positions;
	if (!positions?.length) return null;
	const out = positions.map((p) => {
		const src = p as Record<string, unknown>;
		const o: Record<string, unknown> = {};
		for (const k of SHARE_POSITION_KEYS)
			if (src[k] !== undefined && (showSpeed || k !== 'speed')) o[k] = src[k];
		return o;
	});
	return JSON.stringify({ positions: out });
}
