// src/server.ts
// Load environment variables from .env file
import 'dotenv/config';

import http from 'http';
import https from 'https'; // Optional HTTPS
import fs from 'fs'; // Import fs to read cert files
import { handler } from '../build/handler.js'; 
import { WebSocketServer, WebSocket } from 'ws';
import { parse } from 'url';
import type { IncomingMessage, ServerResponse } from 'http'; // Keep http types
import type { Socket } from 'net';

// --- Environment Variables & Config ---
const PORT = process.env.PORT || '3000';
const HOST = process.env.HOST || '0.0.0.0';
const TRACCAR_URL = process.env.TRACCAR_URL;
const TRACCAR_SESSION_COOKIE = process.env.TRACCAR_SESSION_COOKIE;

// Define certificate paths (relative to project root)
const certPath = './192.0.2.10+3.pem';
const keyPath = './192.0.2.10+3-key.pem';

// Flag to decide whether HTTPS should be used. Default: only if USE_HTTPS env var === 'true' AND cert files are present.
const USE_HTTPS = process.env.USE_HTTPS === 'true';

// --- Validate Environment Variables ---
if (!TRACCAR_URL) {
    console.error("FATAL: TRACCAR_URL environment variable is not set.");
    process.exit(1);
}
if (!TRACCAR_SESSION_COOKIE) {
    console.error("FATAL: TRACCAR_SESSION_COOKIE environment variable is not set.");
    process.exit(1);
}

let httpsOptions: { key: Buffer; cert: Buffer } | undefined;
let useHttps = false;
if (USE_HTTPS) {
    if (fs.existsSync(keyPath) && fs.existsSync(certPath)) {
        httpsOptions = {
            key: fs.readFileSync(keyPath),
            cert: fs.readFileSync(certPath)
        };
        useHttps = true;
    } else {
        console.warn(`USE_HTTPS=true but certificate files not found. Falling back to HTTP.`);
    }
}

let traccarWsUrl = '';
try {
    if (!TRACCAR_URL.startsWith('http')) {
        throw new Error(`Invalid TRACCAR_URL format: ${TRACCAR_URL}`);
    }
    traccarWsUrl = TRACCAR_URL.replace(/^http/, 'ws') + '/api/socket';
} catch (e: any) {
    console.error(`FATAL: Could not determine Traccar WebSocket URL from TRACCAR_URL='${TRACCAR_URL}'. Error: ${e.message}`);
    process.exit(1);
}

// --- Create HTTP/HTTPS Server ---
const skHandler = handler as (req: IncomingMessage, res: ServerResponse, opts?: { origin?: string }) => void;

const baseServer = useHttps && httpsOptions ?
    https.createServer(httpsOptions, (req, res) => skHandler(req, res)) :
    http.createServer((req, res) => skHandler(req, res));

// --- Create WebSocket Server (without attaching it yet) ---
const wss = new WebSocketServer({ noServer: true });

// --- Handle WebSocket Upgrades (Attach to HTTPS Server) ---
baseServer.on('upgrade', (req: IncomingMessage, socket: Socket, head: Buffer) => {
    if (!req || !req.url) {
        socket.destroy();
        return;
    }

    const { pathname } = parse(req.url);

    if (pathname === '/ws/traccar') {
        // --- Authentication via Cookie ---
        const cookieHeader = req.headers.cookie;
        if (!cookieHeader) {
            socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
            socket.destroy();
            return;
        }

        // Basic cookie parsing
        const cookies: Record<string, string> = cookieHeader.split(';').reduce((acc, cookie) => {
            const [name, ...rest] = cookie.trim().split('=');
            if (name) acc[name] = rest.join('=');
            return acc;
        }, {} as Record<string, string>);

        const traccarSessionId = cookies[TRACCAR_SESSION_COOKIE];

        if (!traccarSessionId) {
            socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
            socket.destroy();
            return;
        }

        // --- Upgrade the connection using 'ws' library ---
        wss.handleUpgrade(req, socket, head, (clientWs) => {
            let backendWs: WebSocket | null = null;
            try {
                backendWs = new WebSocket(traccarWsUrl, {
                    headers: {
                        'Cookie': `${TRACCAR_SESSION_COOKIE}=${traccarSessionId}`
                    }
                });
            } catch (err: any) {
                console.error('WSS: Failed to connect to Traccar backend:', err.message);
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
                console.error('WSS Client WS Error:', error);
                if (backendWs && backendWs.readyState !== WebSocket.CLOSED && backendWs.readyState !== WebSocket.CLOSING) {
                    backendWs.close();
                }
            });
            backendWs.on('error', (error) => {
                console.error('WSS Backend WS Error:', error);
                if (clientWs.readyState !== WebSocket.CLOSED && clientWs.readyState !== WebSocket.CLOSING) {
                    clientWs.close(1011, 'Backend connection error');
                }
            });

            // --- Close Handling (ensure cleanup) ---
            clientWs.on('close', (code, reason) => {
                const reasonStr = reason.toString();
                console.log(`WSS Client WS Closed: ${code} ${reasonStr}`);
                if (backendWs && backendWs.readyState !== WebSocket.CLOSED && backendWs.readyState !== WebSocket.CLOSING) {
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

// --- Start Listening (HTTP or HTTPS Server) ---
baseServer.listen(parseInt(PORT, 10), HOST, () => {
    console.log(`${useHttps ? 'HTTPS' : 'HTTP'} Server listening on ${HOST}:${PORT}`);
    console.log(`SvelteKit handler attached for ${useHttps ? 'HTTPS' : 'HTTP'} requests.`);
    console.log(`WebSocket upgrade handler attached for /ws/traccar (${useHttps ? 'WSS' : 'WS'})`);
});

// --- Graceful Shutdown (Target HTTPS Server) --- 
const shutdown = () => {
    console.log('Received shutdown signal. Closing servers...');
    wss.close(() => {
        console.log('WebSocket server closed.');
    });
    // Close the HTTP/HTTPS server
    baseServer.close(() => {
        console.log('HTTP(S) server closed.');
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