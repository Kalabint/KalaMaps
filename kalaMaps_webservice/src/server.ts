// src/server.ts
// Load environment variables from .env file
import 'dotenv/config';

import http from 'http';
import https from 'https'; // Optional HTTPS
import fs from 'fs'; // Import fs to read cert files
import { handler } from '../build/handler.js';
import { WebSocketServer, WebSocket } from 'ws';
import { parse } from 'url';
import { sessionCandidates } from './lib/shared/cookies.js';
import { addressedHost } from './lib/shared/requestHost.js';
import { shareUnlockCookieName, shareUnlockValid } from './lib/shared/shareUnlock.js';
import {
	sessionUser,
	resolveTraccarRelay,
	resolveSoleTraccarRelay,
	resolveShareRelay,
	allowedDeviceIds,
	latestStoredPositions,
	shareTokenDevice,
	type RelayTarget
} from './lib/shared/relayDb.js';
import { recheckSocket, CLOSE_UNAUTHORISED } from './lib/shared/relayRecheck.js';
import { filterFrame, filterShareFrame, tagFrame } from './lib/shared/relayFilter.js';
import { subscribeListChange, subscribePush } from './lib/shared/pushBus.js';
import { createPushRelay, PUSH_FOLLOW_MAX_BYTES } from './lib/shared/pushRelay.js';
import { createSharePush } from './lib/shared/shareFeed.js';
import { guardShareSocket, shareView } from './lib/shared/shareGuard.js';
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

// The WS relay resolves the Traccar upstream from km_connections at upgrade time,
// bound to the viewer's login provenance (the IdP row the user logged in via
// supplies the URL + service token).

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

// Map addresses carry coordinates and share addresses their token: an outside host
// (base map, address search) is told the origin at most. Set for every answer, the
// built files included, so that it does not rest on the browser's default.
function serve(req: IncomingMessage, res: ServerResponse): void {
	res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
	skHandler(req, res);
}

// Create HTTP or HTTPS server, depending on availability
const server: http.Server | https.Server = useHttps
	? https.createServer(httpsOptions as https.ServerOptions, serve)
	: http.createServer(serve);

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
	/** Device filter for the relay; null = all (admin). */
	allowed: Set<number> | null;
}

/**
 * The scope of a session socket, or null when the session is not valid (unknown or
 * expired token, disabled or expired user). The upstream is bound to login
 * provenance: the connection row of the IdP the user logged in via. Local accounts
 * (no remote IdP) and unmatched issuers fall back to the sole enabled connection,
 * if unambiguous; otherwise there is no live upstream.
 */
async function sessionScope(tokens: string[]): Promise<(SessionScope & { token: string }) | null> {
	const user = await sessionUser(tokens);
	if (!user) return null;
	const target =
		(user.oidcIssuer ? await resolveTraccarRelay(user.oidcIssuer) : null) ??
		(await resolveSoleTraccarRelay());
	return {
		token: user.token,
		userId: user.id,
		isAdmin: user.isAdmin,
		target,
		allowed: target ? await allowedDeviceIds(target.serverId, user.id, user.isAdmin) : null
	};
}

/** Whether two resolved upstreams are the same connection with the same credentials. */
function sameUpstream(a: RelayTarget | null, b: RelayTarget | null): boolean {
	if (a === null || b === null) return a === b;
	return a.serverId === b.serverId && a.wsUrl === b.wsUrl && a.serviceToken === b.serviceToken;
}

// --- The socket of a share link ---
async function upgradeShare(
	req: IncomingMessage,
	socket: Socket,
	head: Buffer,
	token: string,
	clientIp: string | undefined
): Promise<void> {
	// A link with a secret needs this link's unlock cookie on the upgrade too.
	const unlockCookie = parseCookies(req.headers.cookie)[shareUnlockCookieName(token)];
	const unlocked = (secretHash: string | null) =>
		!secretHash || shareUnlockValid(token, secretHash, unlockCookie);
	let share: Awaited<ReturnType<typeof shareTokenDevice>>;
	// The link's own connection (of a link that names no server: the sole enabled
	// one). null = the socket is fed from our own tables and the push bus.
	let upstream: RelayTarget | null = null;
	try {
		share = await shareTokenDevice(token);
		if (share) upstream = await resolveShareRelay(share.serverId);
	} catch (err) {
		console.error(
			`WSS: share-token upgrade error (client: ${clientIp}):`,
			err instanceof Error ? err.message : String(err)
		);
		reject(socket, 500, 'Internal Server Error', clientIp);
		return;
	}
	// Unknown/expired token, no server to tell the device by, or locked → refuse.
	if (!share || (!upstream && !share.serverId) || !unlocked(share.secretHash)) {
		reject(socket, 401, 'Unauthorized', clientIp);
		return;
	}
	const { deviceId, serverId } = share;
	const view = shareView(share);
	const link = share;
	wss.handleUpgrade(req, socket, head, (clientWs) => {
		const { send } = guardShareSocket(clientWs, link, view, {
			reload: () => shareTokenDevice(token),
			unlocked,
			// The link's connection enabled, disabled, removed, re-pointed or given a
			// new token: the page reconnects and is fed from what is there then.
			upstreamChanged: async (now) => !sameUpstream(upstream, await resolveShareRelay(now.serverId))
		});
		clientWs.on('error', (error) =>
			console.error(`WSS: share client connection error (${clientIp}):`, error.message)
		);
		console.log(`WSS: share-token ok — device ${deviceId} for client ${clientIp}`);
		if (!upstream) {
			const push = createSharePush({
				serverId: serverId!,
				deviceId,
				subscribe: subscribePush,
				loadLatest: () => latestStoredPositions({ serverId: serverId!, deviceId }),
				send,
				view: () => view
			});
			clientWs.on('close', () => push.dispose());
			push
				.start()
				.catch((err) =>
					console.error(
						`WSS: share initial state failed (client: ${clientIp}):`,
						err instanceof Error ? err.message : String(err)
					)
				);
			return;
		}
		let backendWs: WebSocket;
		try {
			backendWs = new WebSocket(
				`${upstream.wsUrl}?token=${encodeURIComponent(upstream.serviceToken)}`
			);
		} catch (err) {
			console.error(
				`WSS: share backend connection failed (client: ${clientIp}):`,
				err instanceof Error ? err.message : String(err)
			);
			clientWs.close(1011, 'Backend connection failed');
			return;
		}
		// backend -> client only, filtered to the link's single device.
		backendWs.on('message', (message: Buffer | ArrayBuffer | Buffer[]) => {
			const out = filterShareFrame(
				toUtf8(message),
				deviceId,
				view.viewToMs,
				view.viewFromMs,
				view.speed
			);
			if (out !== null) send(out);
		});
		backendWs.on('error', (error) => {
			console.error(`WSS: share backend connection error (client: ${clientIp}):`, error.message);
			if (clientWs.readyState !== WebSocket.CLOSED && clientWs.readyState !== WebSocket.CLOSING) {
				clientWs.close(1011, 'Backend connection error');
			}
		});
		const closeBackend = () => {
			if (backendWs.readyState !== WebSocket.CLOSED && backendWs.readyState !== WebSocket.CLOSING) {
				backendWs.close();
			}
		};
		clientWs.on('error', closeBackend);
		clientWs.on('close', (code, reason) => {
			console.log(`WSS Share Client WS Closed: ${code} ${reason.toString()}`);
			closeBackend();
		});
		backendWs.on('close', (code, reason) => {
			console.log(`WSS Share Backend WS Closed: ${code} ${reason.toString()}`);
			if (clientWs.readyState !== WebSocket.CLOSED && clientWs.readyState !== WebSocket.CLOSING) {
				clientWs.close(1000, 'Backend connection closed normally');
			}
		});
	});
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
	// (non-browser client) is allowed, CSWSH is a browser-only attack. The addressed
	// host is found as for pages, so a proxy that rewrites Host has to be listed in
	// KM_TRUSTED_PROXIES and send X-Forwarded-Host.
	const origin = req.headers.origin;
	if (origin) {
		let originHost: string | null = null;
		try {
			originHost = new URL(origin).host.toLowerCase();
		} catch {
			originHost = null;
		}
		const addressed = addressedHost(
			clientIp ?? '',
			req.headers['x-forwarded-host'] as string | undefined,
			req.headers.host
		);
		if (originHost !== addressed) {
			reject(socket, 403, 'Forbidden', clientIp);
			return;
		}
	}

	// --- Share-token path (PUBLIC) -----------------------------------------------
	// A ?token=<share token> query param is a share link's socket. What it carries is
	// the link's alone, also for a viewer who is logged in: the same frames as for a
	// stranger, whatever that viewer's own rights are. The main app never sends it.
	const shareTokenParam = ((): string | undefined => {
		const q = parse(req.url, true).query.token;
		return typeof q === 'string' ? q : undefined;
	})();
	if (shareTokenParam !== undefined) {
		await upgradeShare(req, socket, head, shareTokenParam, clientIp);
		return;
	}

	// --- Identity: the session cookie, DB-validated (no Traccar cookie anymore) ---
	const cookies = Object.entries(parseCookies(req.headers.cookie)).map(([name, value]) => ({
		name,
		value
	}));
	const tokens = sessionCandidates(
		cookies,
		addressedHost(
			clientIp ?? '',
			req.headers['x-forwarded-host'] as string | undefined,
			req.headers.host
		)
	).map((c) => c.value);
	if (!tokens.length) {
		reject(socket, 401, 'Unauthorized', clientIp);
		return;
	}

	// Validate the session and resolve the live upstream + this user's device authz
	// BEFORE upgrading, so failures 401/500 cleanly at the raw socket.
	let resolved: Awaited<ReturnType<typeof sessionScope>>;
	try {
		resolved = await sessionScope(tokens);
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
	// The re-checks ask for the session this socket was opened with, no other.
	const sessionToken = resolved.token;

	wss.handleUpgrade(req, socket, head, (clientWs) => {
		// The scope in force: the upgrade's, then whatever the last re-check found.
		// The session can end, the user's device permissions can change and a share
		// link can end while the socket is open.
		let scope = initial;
		const target = initial.target;
		// Its first frames place every device at its newest stored fix, with or without an
		// upstream. Push devices (OsmAnd receiver) have none: their fixes arrive over the
		// in-process bus, authorised per event against km_device_access. This runs with or
		// without a Traccar upstream, so a socket that idles on Traccar still gets them.
		const push = createPushRelay({
			subscribe: subscribePush,
			loadAllowed: (serverId) => allowedDeviceIds(serverId, scope.userId, scope.isAdmin),
			loadLatest: latestStoredPositions,
			send: (frame) => {
				if (clientWs.readyState === WebSocket.OPEN) clientWs.send(frame);
			},
			view: () => ({})
		});
		clientWs.on('close', () => push.dispose());
		// A hint only, no device data: the client asks /api/devices, which authorises.
		const unlistenList = subscribeListChange(() => {
			if (clientWs.readyState === WebSocket.OPEN) clientWs.send('{"devicesChanged":true}');
		});
		clientWs.on('close', unlistenList);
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
					`WSS: initial state failed (client: ${clientIp}):`,
					err instanceof Error ? err.message : String(err)
				)
			);
		recheckSocket(clientWs, async () => {
			const now = await sessionScope([sessionToken]);
			if (!now) return { code: CLOSE_UNAUTHORISED, reason: 'Session no longer valid' };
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
			`WSS: session ok — relaying '${target.serverId}' (admin=${initial.isAdmin}) for client ${clientIp}`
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
			// Tagged with the upstream's server id so the client can key by (server, device).
			const out = filterFrame(toUtf8(message), scope.allowed);
			if (out !== null) clientWs.send(tagFrame(out, target.serverId));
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
