import { routingError, websocket_connection_lost } from '$lib/stores/shared';
import { resumeTRCWebSocket, suspendTRCWebSocket } from '$lib/utils/live/traccar_ws';
import { raiseNotice, clearNotice } from './store';

/**
 * The single client seam of the notice layer. Installed once from the
 * protected layout:
 *
 *  - wraps window.fetch as a pure OBSERVER — the response is returned
 *    untouched (never rewritten, retried or swallowed). One wrap covers every
 *    caller of the global, including deck.gl/loaders.gl tile fetches, so no
 *    call-site anywhere needs to know this module exists;
 *  - subscribes to the live-WS and routing state stores.
 *
 * Three signals by design:
 *  - same-origin /api 401  → session expired  (blocking, re-login CTA, live WS closed)
 *  - live WS closed        → connection issue (degraded, auto-clears on open)
 *  - routing request threw → planner offline  (degraded, auto-clears on a route)
 */

const INSTALLED_FLAG = '__kmNoticesInstalled';

/** Is this a request to our own /api/ surface (the only place a 401 means "km session gone")? */
export function isSameOriginApi(input: RequestInfo | URL, origin: string): boolean {
	const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
	let url: URL;
	try {
		url = new URL(raw, origin);
	} catch {
		return false;
	}
	return url.origin === origin && url.pathname.startsWith('/api/');
}

/** Pure classifier: does this (request, status) mean the km session is gone? */
export function isSessionExpiredSignal(
	input: RequestInfo | URL,
	status: number,
	origin: string
): boolean {
	return status === 401 && isSameOriginApi(input, origin);
}

function sessionExpired(): void {
	suspendTRCWebSocket();
	raiseNotice({
		id: 'session-expired',
		severity: 'blocking',
		message: 'Your session has expired.',
		action: {
			label: 'Log in again',
			href: `/?redirect=${encodeURIComponent(window.location.pathname + window.location.search)}`
		}
	});
}

export function installNotices(): void {
	if (typeof window === 'undefined') return;
	const w = window as unknown as Record<string, unknown>;
	if (w[INSTALLED_FLAG]) return; // idempotent: layout remounts, dev HMR
	w[INSTALLED_FLAG] = true;

	const realFetch = window.fetch.bind(window);
	window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
		const res = await realFetch(input, init);
		if (isSessionExpiredSignal(input, res.status, window.location.origin)) {
			sessionExpired();
		} else if (res.ok && isSameOriginApi(input, window.location.origin)) {
			// Self-heal: logout->login is client-side navigation (the store
			// survives), so a successful API response is the only signal that
			// the session is valid again.
			clearNotice('session-expired');
			resumeTRCWebSocket();
		}
		return res;
	};

	websocket_connection_lost.subscribe((lost) => {
		if (lost) {
			raiseNotice({
				id: 'ws-connection',
				severity: 'degraded',
				message: 'Live connection issue — retrying.'
			});
		} else {
			clearNotice('ws-connection');
		}
	});

	// Degraded, not blocking: the planner is one capability and everything else
	// still works without it. Clears on the next route that comes back.
	routingError.subscribe((err) => {
		if (err) {
			raiseNotice({ id: 'routing', severity: 'degraded', message: err });
		} else {
			clearNotice('routing');
		}
	});
}
