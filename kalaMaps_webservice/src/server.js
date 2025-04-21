import http from 'http';
import { handler } from './build/handler.js'; // Import SvelteKit handler from build output
import { WebSocketServer, WebSocket } from 'ws';
import { parse } from 'url';

// Load environment variables (ensure .env is loaded or variables are set globally)
// You might need to install and use dotenv: npm install dotenv
// import dotenv from 'dotenv';
// dotenv.config();

const PORT = process.env.PORT || 3000; // Use port from env or default
const HOST = process.env.HOST || '0.0.0.0';

// --- Environment Variable Checks ---
const TRACCAR_URL = process.env.TRACCAR_URL;
const TRACCAR_SESSION_COOKIE = process.env.TRACCAR_SESSION_COOKIE;

if (!TRACCAR_URL) {
    console.error("FATAL: TRACCAR_URL environment variable is not set.");
    process.exit(1);
}
if (!TRACCAR_SESSION_COOKIE) {
    console.error("FATAL: TRACCAR_SESSION_COOKIE environment variable is not set.");
    process.exit(1);
}

let traccarWsUrl = '';
try {
    if (!TRACCAR_URL.startsWith('http')) {
        throw new Error(`Invalid TRACCAR_URL configured: ${TRACCAR_URL}`);
    }
    traccarWsUrl = TRACCAR_URL.replace(/^http/, 'ws') + '/api/socket';
    console.log(`Traccar Backend WebSocket URL determined as: ${traccarWsUrl}`);
} catch (e) {
    console.error(`FATAL: Could not determine Traccar WebSocket URL from TRACCAR_URL='${TRACCAR_URL}'. Error: ${e.message}`);
    process.exit(1);
}


// --- Create Servers ---
const httpServer = http.createServer((req, res) => {
    // Let SvelteKit handle the HTTP requests
    handler(req, res);
});

const wss = new WebSocketServer({ noServer: true }); // Attach later to httpServer

// --- WebSocket Upgrade Handling ---
httpServer.on('upgrade', (req, socket, head) => {
    // Ensure request and URL are defined
    if (!req || !req.url) {
        socket.destroy();
        return;
    }

    const { pathname } = parse(req.url);
    console.log(`HTTP Server: Received upgrade request for path: ${pathname}`);

    if (pathname === '/ws/traccar') {
        console.log('HTTP Server: Handling upgrade request for /ws/traccar');

        // --- Authentication (Cookie Parsing) ---
        const cookieHeader = req.headers.cookie;
        if (!cookieHeader) {
            console.log('WS Upgrade: No cookie header found. Closing connection.');
            socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
            socket.destroy();
            return;
        }

        const cookies = cookieHeader.split(';').reduce((acc, cookie) => {
            const [name, ...rest] = cookie.trim().split('=');
            acc[name] = rest.join('='); // Handle potential '=' in cookie value
            return acc;
        }, {} as Record<string, string>);

        const traccarSessionId = cookies[TRACCAR_SESSION_COOKIE];

        if (!traccarSessionId) {
            console.log(`WS Upgrade: Traccar session cookie (${TRACCAR_SESSION_COOKIE}) not found. Closing connection.`);
            socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
            socket.destroy();
            return;
        }
        // console.log(`WS Upgrade: Auth successful with session ID.`); // Avoid logging ID

        // --- Handle WebSocket Connection (using wss instance) ---
        wss.handleUpgrade(req, socket, head, (clientWs) => {
            console.log('WSS: Client WebSocket connected via SvelteKit backend.');
            // Note: wss.emit('connection', clientWs, req); is implicitly handled by handleUpgrade's callback

            // --- Connect to Traccar Backend ---
            let backendWs: WebSocket | null = null;
            try {
                console.log(`WSS: Attempting to connect to Traccar backend: ${traccarWsUrl}`);
                backendWs = new WebSocket(traccarWsUrl, {
                    headers: {
                        'Cookie': `${TRACCAR_SESSION_COOKIE}=${traccarSessionId}`
                    }
                });

            } catch (err: any) {
                console.error('WSS: Error creating WebSocket connection to Traccar backend:', err.message);
                clientWs.close(1011, 'Failed to connect to backend service');
                return;
            }

            // --- Relay Logic ---
            clientWs.on('message', (message) => {
                if (backendWs && backendWs.readyState === WebSocket.OPEN) {
                    backendWs.send(message);
                } else {
                     console.log('WSS Client -> Backend: Backend WS not open, cannot relay message.');
                }
            });

            backendWs.on('message', (message) => {
                if (clientWs.readyState === WebSocket.OPEN) {
                    clientWs.send(message);
                } else {
                    console.log('WSS Backend -> Client: Client WS not open, cannot relay message.');
                }
            });

            // --- Error Handling ---
            clientWs.on('error', (error) => {
                console.error('WSS Client WebSocket error:', error);
                if (backendWs && backendWs.readyState !== WebSocket.CLOSED && backendWs.readyState !== WebSocket.CLOSING) {
                    backendWs.close();
                }
            });
            backendWs.on('error', (error) => {
                console.error('WSS Traccar Backend WebSocket error:', error);
                if (clientWs.readyState !== WebSocket.CLOSED && clientWs.readyState !== WebSocket.CLOSING) {
                    clientWs.close(1011, 'Backend connection error');
                }
            });

            // --- Close Handling ---
            clientWs.on('close', (code, reason) => {
                console.log(`WSS Client WebSocket closed: ${code} - ${reason?.toString()}`);
                if (backendWs && backendWs.readyState !== WebSocket.CLOSED && backendWs.readyState !== WebSocket.CLOSING) {
                    console.log('WSS: Closing backend connection due to client closure.');
                    backendWs.close();
                }
            });
            backendWs.on('close', (code, reason) => {
                console.log(`WSS Traccar Backend WebSocket closed: ${code} - ${reason?.toString()}`);
                if (clientWs.readyState !== WebSocket.CLOSED && clientWs.readyState !== WebSocket.CLOSING) {
                    console.log('WSS: Closing client connection due to backend closure.');
                    clientWs.close(1000, 'Backend connection closed');
                }
            });
        });
    } else {
        // Pathname doesn't match '/ws/traccar'
        console.log(`HTTP Server: Upgrade request for path ${pathname} not handled. Destroying socket.`);
        socket.destroy();
    }
});

// --- Start Server ---
httpServer.listen(PORT, HOST, () => {
    console.log(`Server listening on ${HOST}:${PORT}`);
    console.log(`SvelteKit handler attached.`);
    console.log(`WebSocket upgrade handler attached for /ws/traccar`);
});

// Optional: Graceful shutdown handling
process.on('SIGINT', () => {
    console.log('Received SIGINT. Shutting down gracefully...');
    wss.close(() => {
        console.log('WebSocket server closed.');
    });
    httpServer.close(() => {
        console.log('HTTP server closed.');
        process.exit(0);
    });
});

process.on('SIGTERM', () => {
    console.log('Received SIGTERM. Shutting down gracefully...');
    wss.close(() => {
        console.log('WebSocket server closed.');
    });
    httpServer.close(() => {
        console.log('HTTP server closed.');
        process.exit(0);
    });
}); 