// src/server.ts
// Load environment variables from .env file
import 'dotenv/config';

import http from 'http';
import https from 'https'; // Optional HTTPS
import fs from 'fs'; // Import fs to read cert files
import { handler } from '../build/handler.js';
import { WebSocketServer, WebSocket } from 'ws';
import { parse } from 'url';
import { SESSION_COOKIE, TRACCAR_TOKEN_COOKIE } from './lib/shared/cookies.js';
import type { IncomingMessage, ServerResponse } from 'http'; // Keep http types
import type { Socket } from 'net';

// --- Environment Variables & Config ---
const PORT = process.env.PORT || '3000';
const HOST = process.env.HOST || '0.0.0.0';
const TRACCAR_URL = process.env.TRACCAR_URL;

// Define certificate paths (relative to project root)
const certPath = process.env.TLS_CERT_PATH || './cert.pem';
const keyPath = process.env.TLS_KEY_PATH || './key.pem';

// Flag to decide whether HTTPS should be used. Default: only if USE_HTTPS env var === 'true' AND cert files are present.
const USE_HTTPS = process.env.USE_HTTPS === 'true';

// --- Validate Environment Variables ---
if (!TRACCAR_URL) {
	console.error('FATAL: TRACCAR_URL environment variable is not set.');
	process.exit(1);
}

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

let traccarWsUrl = '';
try {
	if (!TRACCAR_URL.startsWith('http')) {
		throw new Error(`Invalid TRACCAR_URL format: ${TRACCAR_URL}`);
	}
	traccarWsUrl = TRACCAR_URL.replace(/^http/, 'ws') + '/api/socket';
} catch (e) {
	console.error(
		`FATAL: Could not determine Traccar WebSocket URL from TRACCAR_URL='${TRACCAR_URL}'. Error: ${e instanceof Error ? e.message : String(e)}`
	);
	process.exit(1);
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

// Expose wss to SimulationEngine (src/lib/server/simEngine.ts) via globalThis.
// The engine is a singleton loaded by SvelteKit routes in the same process;
// it reads this reference whenever it needs to broadcast positions.
(globalThis as typeof globalThis & { __kalaMapsSimWss?: WebSocketServer }).__kalaMapsSimWss = wss;

// --- Handle WebSocket Upgrades ---
server.on('upgrade', (req: IncomingMessage, socket: Socket, head: Buffer) => {
	if (!req || !req.url) {
		socket.destroy();
		return;
	}

	const { pathname } = parse(req.url);

	if (pathname === '/ws/traccar') {
		const clientIp = req.socket.remoteAddress;
		console.log(`WSS: WebSocket upgrade request from ${clientIp}`);

		// --- Authentication via Cookie ---
		const cookieHeader = req.headers.cookie;
		if (!cookieHeader) {
			console.log(`WSS: Auth failed - no Cookie header present (client: ${clientIp})`);
			socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
			socket.destroy();
			return;
		}

		// Basic cookie parsing
		const cookies: Record<string, string> = cookieHeader.split(';').reduce(
			(acc, cookie) => {
				const [name, ...rest] = cookie.trim().split('=');
				if (name) acc[name] = rest.join('=');
				return acc;
			},
			{} as Record<string, string>
		);

		const traccarToken = cookies[TRACCAR_TOKEN_COOKIE];
		const sessionToken = cookies[SESSION_COOKIE];

		// Require *a* session. A local (non-Traccar) login carries only km_session and has
		// no Traccar feed — reject only when NEITHER cookie is present.
		if (!traccarToken && !sessionToken) {
			const availableCookies = Object.keys(cookies).join(', ') || 'none';
			console.log(
				`WSS: Auth failed - no session cookie (client: ${clientIp}, available cookies: ${availableCookies})`
			);
			socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
			socket.destroy();
			return;
		}

		// --- Upgrade the connection using 'ws' library ---
		wss.handleUpgrade(req, socket, head, (clientWs) => {
			// Local session, no Traccar token: ANSWER the upgrade and keep the socket open,
			// idle. Local has no Traccar feed, so there is no upstream to relay; the socket
			// is held open (not 401'd) so future local-use features can use it.
			if (!traccarToken) {
				console.log(`WSS: local session — socket open, no Traccar relay (client: ${clientIp})`);
				clientWs.on('error', (err) =>
					console.error(`WSS: local client WS error (${clientIp}):`, err.message)
				);
				return;
			}

			console.log(
				`WSS: Auth successful - establishing Traccar backend connection (client: ${clientIp})`
			);
			let backendWs: WebSocket | null = null;
			try {
				// Traccar WebSocket supports token authentication via query parameter
				// See AsyncSocketServlet.java:63-67 - loginService.login(token)
				const traccarWsUrlWithToken = `${traccarWsUrl}?token=${encodeURIComponent(traccarToken)}`;
				console.log(`WSS: Initiating backend connection to ${traccarWsUrl} (client: ${clientIp})`);
				backendWs = new WebSocket(traccarWsUrlWithToken);
			} catch (err) {
				console.error(
					`WSS: Backend connection failed (client: ${clientIp}):`,
					err instanceof Error ? err.message : String(err)
				);
				clientWs.close(1011, 'Backend connection failed');
				return;
			}

			// --- WebSocket Relay Logic ---
			clientWs.on('message', (message: Buffer | string) => {
				if (backendWs && backendWs.readyState === WebSocket.OPEN) {
					backendWs.send(message);
				}
			});

			backendWs.on('message', (message: Buffer | ArrayBuffer | Buffer[]) => {
				if (clientWs.readyState === WebSocket.OPEN) {
					let messageToSend: string;
					if (Buffer.isBuffer(message)) {
						messageToSend = message.toString('utf8');
					} else if (message instanceof ArrayBuffer) {
						messageToSend = Buffer.from(message).toString('utf8');
					} else if (Array.isArray(message)) {
						messageToSend = Buffer.concat(message).toString('utf8');
					} else {
						messageToSend = String(message);
					}
					clientWs.send(messageToSend);
				}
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
	} else {
		socket.destroy();
	}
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
