// Pure frame-filtering for the WS relay (src/server.ts). Kept dependency-free
// (no $lib / $env / pg) so the single-file tsc relay build can import it AND a
// vitest unit test can exercise it directly. This is the access-control boundary
// on the live feed: with a shared service token upstream, the relay must strip
// every device the viewer is not allowed to see before forwarding.

export interface TraccarFrame {
	devices?: Array<{ id?: unknown }>;
	positions?: Array<{ deviceId?: unknown; fixTime?: unknown }>;
	events?: Array<{ deviceId?: unknown }>;
}

/**
 * Filter one live Traccar frame to the ids the viewer may see.
 *   allowed === null  -> admin/all: forward the raw frame unchanged.
 *   allowed is a Set  -> keep only devices (by id) / positions & events (by
 *                        deviceId) in the set.
 * Returns the JSON string to forward, or null when nothing in the frame is
 * visible to this viewer (caller sends nothing) or the input is not valid JSON.
 */
export function filterFrame(
	raw: string,
	allowed: Set<number> | null,
	maxFixTimeMs?: number
): string | null {
	// `maxFixTimeMs` caps a windowed share's live feed at its view_to (positions
	// past it are dropped). Existing callers pass it undefined → unchanged behaviour.
	if (allowed === null) return raw;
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
			out.devices = d;
			any = true;
		}
	}
	if (Array.isArray(data.positions)) {
		const p = data.positions.filter((x) => {
			if (!allowed.has(idOf(x, 'deviceId'))) return false;
			if (maxFixTimeMs !== undefined) {
				const ft = Date.parse(String((x as Record<string, unknown>).fixTime ?? ''));
				if (!Number.isFinite(ft) || ft > maxFixTimeMs) return false;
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
