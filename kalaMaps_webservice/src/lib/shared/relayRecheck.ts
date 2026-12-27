// Re-checks an open relay socket's authorisation for as long as it stays open.
// The relay (src/server.ts) authorises a socket once, at the upgrade. Without this
// an open socket outlives what authorised it: a logout, an expired session, a
// disabled user, a removed device permission, a revoked or expired share link.
// Like ./relayDb.ts this module must stay free of $lib / $env / SvelteKit: the
// relay is compiled by a bare `tsc src/server.ts`.

/** Seconds between two checks of one socket: KM_WS_RECHECK_S, default 60. */
export const RECHECK_MS = Math.max(1, Number(process.env.KM_WS_RECHECK_S) || 60) * 1000;

/**
 * Close code for a socket whose authorisation ended ("policy violation", the code
 * Traccar uses for the same case). The browser clients do not reconnect on it.
 */
export const CLOSE_UNAUTHORISED = 1008;

/** Why a check ends the socket; null keeps it open. */
export type RecheckVerdict = { code: number; reason: string } | null;

/** The part of a `ws` WebSocket this module needs. */
export interface RecheckSocket {
	readyState: number;
	close(code: number, reason: string): void;
	on(event: 'close', listener: () => void): unknown;
}

const OPEN = 1;

/**
 * Run `check` every `intervalMs` until the socket closes. A verdict closes the
 * socket with its code and reason; null keeps it, and `check` may then have
 * refreshed the caller's filter state. A check that throws (database unreachable)
 * keeps the socket and is tried again at the next tick: an outage must not drop
 * every live view. A check still running at the next tick is not started twice.
 * The returned function checks at once; it resolves true when the socket may go
 * on, false when it was closed or the check could not tell.
 */
export function recheckSocket(
	ws: RecheckSocket,
	check: () => Promise<RecheckVerdict>,
	intervalMs: number = RECHECK_MS
): () => Promise<boolean> {
	let running: Promise<boolean> | null = null;
	let ended = false;
	const run = async (): Promise<boolean> => {
		try {
			const verdict = await check();
			if (!verdict) return !ended;
			ended = true;
			clearInterval(timer);
			if (ws.readyState === OPEN) ws.close(verdict.code, verdict.reason);
		} catch (err) {
			console.error('WSS: re-check failed:', err instanceof Error ? err.message : String(err));
		}
		return false;
	};
	const start = () =>
		(running = run().finally(() => {
			running = null;
		}));
	const timer = setInterval(() => {
		if (!running) void start();
	}, intervalMs);
	ws.on('close', () => clearInterval(timer));
	// A check under way may have read the database before the change that asks for this one.
	return () => (running ? running.then(start) : start());
}
