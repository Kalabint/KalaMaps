// src/server.ts
// Load environment variables from .env file
import 'dotenv/config';

import http from 'http';
import https from 'https'; // Optional HTTPS
import fs from 'fs'; // Import fs to read cert files
import { handler } from '../build/handler.js';
import { WebSocketServer, WebSocket } from 'ws';
import { parse } from 'url';
import { SESSION_COOKIE } from './lib/shared/cookies.js';
import { shareUnlockCookieName, shareUnlockValid } from './lib/shared/shareUnlock.js';
import {
	sessionUser,
	resolveTraccarRelay,
	resolveSoleTraccarRelay,
	resolveShareRelay,
	allowedDeviceIds,
	latestPushPositions,
	shareTokenDevice,
	type RelayTarget
} from './lib/shared/relayDb.js';
import { recheckSocket, CLOSE_UNAUTHORISED } from './lib/shared/relayRecheck.js';
import { filterFrame, filterShareFrame, tagFrame } from './lib/shared/relayFilter.js';
import { subscribePush } from './lib/shared/pushBus.js';
import { createPushRelay, PUSH_FOLLOW_MAX_BYTES } from './lib/shared/pushRelay.js';
import type { IncomingMessage, ServerResponse } from 'http'; // Keep http types
import type { Socket } from 'net';

// Last-resort net: a stray rejection/exception (a dependency's fire-and-forget,
// an unhandled pg event) must not take the whole webservice down — a DB restart
// crash-looped the server through Node's default fatal behavior. Log loudly and
// keep serving; the docker healthcheck restarts a genuinely wedged process.
process.on('unhandledRejection', (reason) => {
	console.error('UNHANDLED REJECTION (kept alive):', reason);
});
process.on('uncaughtException', (err) => {
	console.error('UNCAUGHT EXCEPTION (kept alive):', err);
});

// --- Environment Variables & Config ---
const PORT = process.env.PORT || '3000';
const HOST = process.env.HOST || '0.0.0.0';

// The Traccar upstream is no longer read from env — the WS relay resolves it from
// km_connections at upgrade time, bound to the viewer's login provenance (the IdP
// row the user logged in via supplies the URL + service token).

// Define certificate paths (relative to project root)
const certPath = process.env.TLS_CERT_PATH || './cert.pem';
const keyPath = process.env.TLS_KEY_PATH || './key.pem';

// Flag to decide whether HTTPS should be used. Default: only if USE_HTTPS env var === 'true' AND cert files are present.
const USE_HTTPS = process.env.USE_HTTPS === 'true';

let useHttps = USE_HTTPS;
let httpsOptions: { key: Buffer; cert: Buffer } | undefined;

if (useHttps) {
	try {
		if (fs.existsSync(keyPath) && fs.existsSync(certPath)) {
			httpsOptions = {
				key: fs.readFileSync(keyPath),
				cert: fs.readFileSync(certPath)
			};
		} else {
			useHttps = false;
		}
	} catch {
		useHttps = false;
	}
}

// --- Create HTTPS Server ---
// Type assertion for the SvelteKit handler function signature
const skHandler = handler as (
	req: IncomingMessage,
	res: ServerResponse,
	opts?: { origin?: string }
) => void;

// Create HTTP or HTTPS server, depending on availability
const server: http.Server | https.Server = useHttps
	? https.createServer(httpsOptions as https.ServerOptions, (req, res) => skHandler(req, res))
	: http.createServer((req, res) => skHandler(req, res));

// --- Create WebSocket Server (without attaching it yet) ---
const wss = new WebSocketServer({ noServer: true });

// --- Cookie parsing (raw node, no SvelteKit) ---
function parseCookies(header: string | undefined): Record<string, string> {
	if (!header) return {};
	return header.split(';').reduce(
		(acc, cookie) => {
			const [name, ...rest] = cookie.trim().split('=');
			if (name) acc[name] = rest.join('=');
			return acc;
		},
		{} as Record<string, string>
	);
}

function reject(socket: Socket, code: number, reason: string, clientIp?: string): void {
	console.log(`WSS: upgrade rejected ${code} (${reason}) client: ${clientIp}`);
	// The client may already have gone away during the async auth window — writing
	// to a destroyed socket throws, so guard it (the destroy() below still cleans up).
	try {
		socket.write(`HTTP/1.1 ${code} ${reason}\r\n\r\n`);
	} catch {
		/* socket already closed */
	}
	socket.destroy();
}

function toUtf8(message: Buffer | ArrayBuffer | Buffer[]): string {
	if (Buffer.isBuffer(message)) return message.toString('utf8');
	if (message instanceof ArrayBuffer) return Buffer.from(message).toString('utf8');
	if (Array.isArray(message)) return Buffer.concat(message).toString('utf8');
	return String(message);
}

/** What a session socket may receive. Resolved at the upgrade and again at every re-check. */
interface SessionScope {
	userId: number;
	isAdmin: boolean;
	/** The live upstream; null = none, the socket stays open and idle. */
	target: RelayTarget | null;
	/**
	 * Device filter for the relay; null = all (admin). Normally the user's full
	 * authz; on a /tripshare socket (?token=) narrowed to the share token's one device.
	 */
	allowed: Set<number> | null;
	/** view_to cap of a fixed-window share token (undefined = live / unbounded). */
	viewToMs: number | undefined;
	/** view_from floor of a share token: live frames from before the window start are dropped. */
	viewFromMs: number | undefined;
	/**
	 * Set when a valid share token narrowed the scope AND the user may see its device:
	 * the relay then sends the minimal share frame (positions only, six fields, no ids).
	 */
	shareDeviceId: number | undefined;
	/** A valid share token narrowed this scope. */
	shareScoped: boolean;
}

/**
 * The scope of a session socket, or null when the session is not valid (unknown or
 * expired token, disabled or expired user). The upstream is bound to login
 * provenance: the connection row of the IdP the user logged in via. Local accounts
 * (no remote IdP) and unmatched issuers fall back to the sole enabled connection,
 * if unambiguous; otherwise there is no live upstream.
 */
async function sessionScope(
	sessionToken: string,
	shareTokenParam: string | undefined
): Promise<SessionScope | null> {
	const user = await sessionUser(sessionToken);
	if (!user) return null;
	const target =
		(user.oidcIssuer ? await resolveTraccarRelay(user.oidcIssuer) : null) ??
		(await resolveSoleTraccarRelay());
	const scope: SessionScope = {
		userId: user.id,
		isAdmin: user.isAdmin,
		target,
		allowed: target ? await allowedDeviceIds(target.serverId, user.id, user.isAdmin) : null,
		viewToMs: undefined,
		viewFromMs: undefined,
		shareDeviceId: undefined,
		shareScoped: false
	};

	// A logged-in viewer opening a /tripshare link authenticates with THIS
	// session (user scope + their relay above), not the share token — but the
	// share view must still show only the share link's device + window, incl. the
	// WS. So narrow the session's device authz to the share token's single device
	// and carry its view_to cap. Admin (allowed === null = sees all) narrows to
	// exactly that device; a scoped user narrows to it only if it's within their
	// authz (else empty → no live data, matching "user scope"). An unknown/expired
	// token leaves the full session scope (the /tripshare page 404s anyway).
	if (shareTokenParam) {
		const share = await shareTokenDevice(shareTokenParam);
		if (share) {
			// A link names its connection. When that is not the viewer's own upstream,
			// the feed comes from the link's connection and the viewer's permissions
			// on that server decide. A link without a server keeps the viewer's upstream.
			if (share.serverId && scope.target?.serverId !== share.serverId) {
				scope.target = await resolveShareRelay(share.serverId);
				scope.allowed = scope.target
					? await allowedDeviceIds(scope.target.serverId, user.id, user.isAdmin)
					: null;
			}
			const mayView = scope.allowed === null || scope.allowed.has(share.deviceId);
			scope.allowed = mayView ? new Set<number>([share.deviceId]) : new Set<number>();
			scope.viewToMs = share.viewTo ? share.viewTo.getTime() : undefined;
			scope.viewFromMs = share.viewFrom.getTime();
			// The user lacks access to the device: stays undefined and allowed is
			// empty, so filterFrame forwards nothing.
			if (mayView) scope.shareDeviceId = share.deviceId;
			scope.shareScoped = true;
		}
	}
	return scope;
}

/** Whether two resolved upstreams are the same connection with the same credentials. */
function sameUpstream(a: RelayTarget | null, b: RelayTarget | null): boolean {
	if (a === null || b === null) return a === b;
	return a.serverId === b.serverId && a.wsUrl === b.wsUrl && a.serviceToken === b.serviceToken;
}

// --- Handle WebSocket Upgrades ---
server.on('upgrade', async (req: IncomingMessage, socket: Socket, head: Buffer) => {
	if (!req || !req.url) {
		socket.destroy();
		return;
	}

	const { pathname } = parse(req.url);
	if (pathname !== '/ws/traccar') {
		socket.destroy();
		return;
	}

	const clientIp = req.socket.remoteAddress;
	console.log(`WSS: WebSocket upgrade request from ${clientIp}`);

	// Same-origin guard (CSWSH defense-in-depth on top of the SameSite=Lax cookie).
	// Browsers always send Origin on a WS handshake, set to the page origin; a
	// cross-site new WebSocket() therefore fails host match here. A missing Origin
	// (non-browser client) is allowed — CSWSH is a browser-only attack. Behind a
	// TLS-terminating proxy that rewrites Host, set X-Forwarded-Host or relax this.
	const origin = req.headers.origin;
	if (origin) {
		let originHost: string | null = null;
		try {
			originHost = new URL(origin).host;
		} catch {
			originHost = null;
		}
		if (originHost !== req.headers.host) {
			reject(socket, 403, 'Forbidden', clientIp);
			return;
		}
	}

	// --- Share-token path (PUBLIC, no session) -----------------------------------
	// A ?token=<share token> query param authenticates a share-link socket for an
	// ANONYMOUS viewer (no km_session cookie): the server opens the upstream with its
	// OWN service token and relays a feed scoped to the token's single device, capped
	// at view_to. A LOGGED-IN viewer opening the same /tripshare link does NOT take
	// this path — they authenticate with their own session below (user scope, their
	// relay), and that session path narrows the feed to the share device (see there).
	// So the share token is never the auth for someone who is logged in; it only ever
	// authorizes an anonymous socket. The main app never sends ?token=.
	const shareTokenParam = ((): string | undefined => {
		const q = parse(req.url, true).query.token;
		return typeof q === 'string' ? q : undefined;
	})();
	const hasSessionCookie = Boolean(parseCookies(req.headers.cookie)[SESSION_COOKIE]);
	if (shareTokenParam && !hasSessionCookie) {
		let share: Awaited<ReturnType<typeof shareTokenDevice>>;
		let shareTarget: RelayTarget | null;
		try {
			share = await shareTokenDevice(shareTokenParam);
			// The link's own connection; a link without one: the sole enabled connection.
			shareTarget = share ? await resolveShareRelay(share.serverId) : null;
		} catch (err) {
			console.error(
				`WSS: share-token upgrade error (client: ${clientIp}):`,
				err instanceof Error ? err.message : String(err)
			);
			reject(socket, 500, 'Internal Server Error', clientIp);
			return;
		}
		// Unknown/expired token, or no upstream to relay (the link's connection is gone
		// or disabled; a link without one and no sole connection) → refuse.
		if (!share || !shareTarget) {
			reject(socket, 401, 'Unauthorized', clientIp);
			return;
		}
		// A link with a secret needs this link's unlock cookie on the upgrade too.
		const unlockCookie = parseCookies(req.headers.cookie)[shareUnlockCookieName(shareTokenParam)];
		if (share.secretHash && !shareUnlockValid(shareTokenParam, share.secretHash, unlockCookie)) {
			reject(socket, 401, 'Unauthorized', clientIp);
			return;
		}
		// A fixed-window token still gets the live feed, but capped at view_to
		// (undefined = null view_to = live / unbounded).
		let viewToMs = share.viewTo ? share.viewTo.getTime() : undefined;
		// Lower bound: drop live frames from before view_from (e.g. Traccar's last-known
		// position pushed on subscribe), which would otherwise leak a pre-window fix.
		let viewFromMs = share.viewFrom.getTime();
		const relayTarget: RelayTarget = shareTarget;
		console.log(
			`WSS: share-token ok — relaying '${relayTarget.serverId}' device ${share.deviceId} for client ${clientIp}`
		);
		wss.handleUpgrade(req, socket, head, (clientWs) => {
			// The link can be revoked, expire or get another window while the socket is open.
			recheckSocket(clientWs, async () => {
				const now = await shareTokenDevice(shareTokenParam);
				if (!now) return { code: CLOSE_UNAUTHORISED, reason: 'Share link no longer valid' };
				// The secret was changed or cleared: this socket's unlock cookie is stale.
				if (now.secretHash && !shareUnlockValid(shareTokenParam, now.secretHash, unlockCookie))
					return { code: CLOSE_UNAUTHORISED, reason: 'Share link no longer valid' };
				// The link's connection disabled, removed, re-pointed or given a new token:
				// the open backend socket belongs to the old one.
				if (!sameUpstream(relayTarget, await resolveShareRelay(now.serverId))) {
					return { code: 1012, reason: 'Upstream changed' };
				}
				viewToMs = now.viewTo ? now.viewTo.getTime() : undefined;
				viewFromMs = now.viewFrom.getTime();
				return null;
			});
			let backendWs: WebSocket | null = null;
			try {
				backendWs = new WebSocket(
					`${relayTarget.wsUrl}?token=${encodeURIComponent(relayTarget.serviceToken)}`
				);
			} catch (err) {
				console.error(
					`WSS: share backend connection failed (client: ${clientIp}):`,
					err instanceof Error ? err.message : String(err)
				);
				clientWs.close(1011, 'Backend connection failed');
				return;
			}
			// backend -> client only, filtered to the token's single device.
			backendWs.on('message', (message: Buffer | ArrayBuffer | Buffer[]) => {
				if (clientWs.readyState !== WebSocket.OPEN) return;
				const filtered = filterShareFrame(toUtf8(message), share.deviceId, viewToMs, viewFromMs);
				if (filtered !== null) clientWs.send(filtered);
			});
			clientWs.on('error', (error) => {
				console.error(`WSS: share client connection error (${clientIp}):`, error.message);
				if (
					backendWs &&
					backendWs.readyState !== WebSocket.CLOSED &&
					backendWs.readyState !== WebSocket.CLOSING
				) {
					backendWs.close();
				}
			});
			backendWs.on('error', (error) => {
				console.error(`WSS: share backend connection error (client: ${clientIp}):`, error.message);
				if (clientWs.readyState !== WebSocket.CLOSED && clientWs.readyState !== WebSocket.CLOSING) {
					clientWs.close(1011, 'Backend connection error');
				}
			});
			clientWs.on('close', (code, reason) => {
				console.log(`WSS Share Client WS Closed: ${code} ${reason.toString()}`);
				if (
					backendWs &&
					backendWs.readyState !== WebSocket.CLOSED &&
					backendWs.readyState !== WebSocket.CLOSING
				) {
					backendWs.close();
				}
			});
			backendWs.on('close', (code, reason) => {
				console.log(`WSS Share Backend WS Closed: ${code} ${reason.toString()}`);
				if (clientWs.readyState !== WebSocket.CLOSED && clientWs.readyState !== WebSocket.CLOSING) {
					clientWs.close(1000, 'Backend connection closed normally');
				}
			});
		});
		return;
	}

	// --- Identity: the km_session cookie, DB-validated (no Traccar cookie anymore) ---
	const sessionToken = parseCookies(req.headers.cookie)[SESSION_COOKIE];
	if (!sessionToken) {
		reject(socket, 401, 'Unauthorized', clientIp);
		return;
	}

	// Validate the session and resolve the live upstream + this user's device authz
	// BEFORE upgrading, so failures 401/500 cleanly at the raw socket.
	let resolved: SessionScope | null;
	try {
		resolved = await sessionScope(sessionToken, shareTokenParam);
	} catch (err) {
		console.error(
			`WSS: upgrade auth error (client: ${clientIp}):`,
			err instanceof Error ? err.message : String(err)
		);
		reject(socket, 500, 'Internal Server Error', clientIp);
		return;
	}
	if (!resolved) {
		reject(socket, 401, 'Unauthorized', clientIp);
		return;
	}
	const initial: SessionScope = resolved;

	wss.handleUpgrade(req, socket, head, (clientWs) => {
		// The scope in force: the upgrade's, then whatever the last re-check found.
		// The session can end, the user's device permissions can change and a share
		// link can end while the socket is open.
		let scope = initial;
		const target = initial.target;
		// Push devices (OsmAnd receiver) have no upstream: their fixes arrive over the
		// in-process bus, authorised per event against km_device_access. This runs with or
		// without a Traccar upstream, so a socket that idles on Traccar still gets them.
		const push = createPushRelay({
			subscribe: subscribePush,
			loadAllowed: (serverId) => allowedDeviceIds(serverId, scope.userId, scope.isAdmin),
			loadLatest: latestPushPositions,
			send: (frame) => {
				if (clientWs.readyState === WebSocket.OPEN) clientWs.send(frame);
			},
			view: () => ({
				viewToMs: scope.viewToMs,
				viewFromMs: scope.viewFromMs,
				shareScoped: scope.shareScoped
			})
		});
		clientWs.on('close', () => push.dispose());
		// The browser's one client frame: which device it follows (sets the push feed
		// rate only). Handled here and never forwarded to the Traccar backend socket,
		// which no client frame ever reaches. Binary frames are not follow messages.
		clientWs.on('message', (data: unknown, isBinary: boolean) => {
			if (isBinary || !Buffer.isBuffer(data) || data.length > PUSH_FOLLOW_MAX_BYTES) return;
			push.onClientMessage(data.toString('utf8'));
		});
		push
			.sendInitial()
			.catch((err) =>
				console.error(
					`WSS: push initial state failed (client: ${clientIp}):`,
					err instanceof Error ? err.message : String(err)
				)
			);
		recheckSocket(clientWs, async () => {
			const now = await sessionScope(sessionToken, shareTokenParam);
			if (!now) return { code: CLOSE_UNAUTHORISED, reason: 'Session no longer valid' };
			// The share link that narrowed this socket ended: so does the narrowed view.
			if (scope.shareScoped && !now.shareScoped) {
				return { code: CLOSE_UNAUTHORISED, reason: 'Share link no longer valid' };
			}
			// Another upstream (a connection disabled, enabled, re-pointed or given a new
			// service token): the open backend socket and the device ids belong to the
			// old one. Close so the client reconnects into the new one.
			if (!sameUpstream(target, now.target)) return { code: 1012, reason: 'Upstream changed' };
			scope = now;
			await push.refresh();
			return null;
		});

		// No live upstream for this viewer: local account (no remote IdP) or the login
		// IdP's connection row is disabled / not a data source. Answer the upgrade and
		// hold the socket open, idle — not 401'd, so the client's reconnect loop stays
		// quiet and local-only features can use it.
		if (!target) {
			console.log(
				`WSS: no upstream for this session — socket open, no relay (client: ${clientIp})`
			);
			clientWs.on('error', (err) =>
				console.error(`WSS: idle client WS error (${clientIp}):`, err.message)
			);
			return;
		}

		console.log(
			`WSS: session ok — relaying '${target.serverId}' (admin=${initial.isAdmin}${
				shareTokenParam
					? `, share-scoped to devices [${[...(initial.allowed ?? [])].join(',')}]`
					: ''
			}) for client ${clientIp}`
		);
		let backendWs: WebSocket | null = null;
		try {
			// Traccar WebSocket authenticates the connection's SERVICE token via query
			// param (AsyncSocketServlet.java:63-67 - loginService.login(token)); the
			// browser never carries a Traccar credential now — km filters the feed below.
			backendWs = new WebSocket(`${target.wsUrl}?token=${encodeURIComponent(target.serviceToken)}`);
		} catch (err) {
			console.error(
				`WSS: Backend connection failed (client: ${clientIp}):`,
				err instanceof Error ? err.message : String(err)
			);
			clientWs.close(1011, 'Backend connection failed');
			return;
		}

		// --- Relay: backend -> client only, filtered to the viewer's device set ---
		// The browser cannot drive the shared service-token upstream, so client
		// messages are intentionally NOT forwarded.
		backendWs.on('message', (message: Buffer | ArrayBuffer | Buffer[]) => {
			if (clientWs.readyState !== WebSocket.OPEN) return;
			// The share-narrowed frame stays minimal (no ids); every other frame is
			// tagged with the upstream's server id so the client can key by (server, device).
			const raw = toUtf8(message);
			let out: string | null;
			if (scope.shareDeviceId !== undefined) {
				out = filterShareFrame(raw, scope.shareDeviceId, scope.viewToMs, scope.viewFromMs);
			} else {
				out = filterFrame(raw, scope.allowed, scope.viewToMs, scope.viewFromMs);
				if (out !== null) out = tagFrame(out, target.serverId);
			}
			if (out !== null) clientWs.send(out);
		});

		// --- Error Handling ---
		clientWs.on('error', (error) => {
			console.error(`WSS: Client connection error (${clientIp}):`, error.message);
			if (
				backendWs &&
				backendWs.readyState !== WebSocket.CLOSED &&
				backendWs.readyState !== WebSocket.CLOSING
			) {
				backendWs.close();
			}
		});
		backendWs.on('error', (error) => {
			console.error(`WSS: Backend connection error (client: ${clientIp}):`, error.message);
			if (clientWs.readyState !== WebSocket.CLOSED && clientWs.readyState !== WebSocket.CLOSING) {
				clientWs.close(1011, 'Backend connection error');
			}
		});

		// --- Close Handling (ensure cleanup) ---
		clientWs.on('close', (code, reason) => {
			const reasonStr = reason.toString();
			console.log(`WSS Client WS Closed: ${code} ${reasonStr}`);
			if (
				backendWs &&
				backendWs.readyState !== WebSocket.CLOSED &&
				backendWs.readyState !== WebSocket.CLOSING
			) {
				console.log('WSS: Closing backend WS due to client WS closure.');
				backendWs.close();
			}
		});
		backendWs.on('close', (code, reason) => {
			const reasonStr = reason.toString();
			console.log(`WSS Backend WS Closed: ${code} ${reasonStr}`);
			if (clientWs.readyState !== WebSocket.CLOSED && clientWs.readyState !== WebSocket.CLOSING) {
				console.log('WSS: Closing client WS due to backend WS closure.');
				clientWs.close(1000, 'Backend connection closed normally');
			}
		});
	});
});

// --- Start Listening ---
server.listen(parseInt(PORT, 10), HOST, () => {
	const proto = useHttps ? 'HTTPS' : 'HTTP';
	console.log(`${proto} Server listening on ${HOST}:${PORT}`);
});

// --- Graceful Shutdown (Target HTTPS Server) ---
const shutdown = () => {
	console.log('Received shutdown signal. Closing servers...');
	wss.close(() => {
		console.log('WebSocket server closed.');
	});
	// Close the main HTTP/HTTPS server
	server.close(() => {
		console.log('Server closed.');
		process.exit(0);
	});
	// Force close after timeout
	setTimeout(() => {
		console.error('Graceful shutdown timed out. Forcing exit.');
		process.exit(1);
	}, 5000); // 5 seconds timeout
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
