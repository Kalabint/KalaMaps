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
 */
export function recheckSocket(
	ws: RecheckSocket,
	check: () => Promise<RecheckVerdict>,
	intervalMs: number = RECHECK_MS
): void {
	let busy = false;
	const timer = setInterval(async () => {
		if (busy) return;
		busy = true;
		try {
			const verdict = await check();
			if (verdict) {
				clearInterval(timer);
				if (ws.readyState === OPEN) ws.close(verdict.code, verdict.reason);
			}
		} catch (err) {
			console.error('WSS: re-check failed:', err instanceof Error ? err.message : String(err));
		} finally {
			busy = false;
		}
	}, intervalMs);
	ws.on('close', () => clearInterval(timer));
}
