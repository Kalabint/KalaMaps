/**
 * How far back the live trail reaches: one owner for the map trail's prune
 * horizon (live/dataProcessing.ts) and /api/live-bridge's cap on `from`, so a
 * backfill never fetches fixes older than the trail ever keeps. Dependency-free:
 * the server route and the client both import it.
 */
export const LIVE_TRAIL_MAX_AGE_MS = 60 * 60_000;

/** Up to this many devices moving at once, the map trail keeps its full length. */
const FULL_TRAIL_MOVING = 5;
const MIN_TRAIL_AGE_MS = 60_000;

/**
 * The map trail's age limit for `moving` devices. It falls with the square of the
 * count: many trails of full length cover the roads and the heatmap under them.
 */
export function trailAgeMs(moving: number): number {
	if (moving <= FULL_TRAIL_MOVING) return LIVE_TRAIL_MAX_AGE_MS;
	return Math.max(MIN_TRAIL_AGE_MS, LIVE_TRAIL_MAX_AGE_MS * (FULL_TRAIL_MOVING / moving) ** 2);
}

/** /api/live-bridge's window when the request names no usable `from`. */
export const BRIDGE_DEFAULT_MS = 10 * 60_000;

/**
 * /api/live-bridge's window for its `from` query value (epoch ms):
 * [max(from, now - LIVE_TRAIL_MAX_AGE_MS), now]. Absent, empty or not a number:
 * the last BRIDGE_DEFAULT_MS. A `from` after now reads as now, so the window is
 * empty rather than inverted.
 */
export function bridgeWindow(fromParam: string | null, now = Date.now()): { from: Date; to: Date } {
	const asked = fromParam?.trim() ? Number(fromParam) : NaN;
	const from = Number.isFinite(asked)
		? Math.min(now, Math.max(asked, now - LIVE_TRAIL_MAX_AGE_MS))
		: now - BRIDGE_DEFAULT_MS;
	return { from: new Date(from), to: new Date(now) };
}
