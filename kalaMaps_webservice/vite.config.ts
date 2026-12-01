import { svelteTesting } from '@testing-library/svelte/vite';
import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vitest/config';
import fs from 'fs';
import path from 'path';

// Define the target backend port (adjust if your 'npm start' runs on a different port)
const BACKEND_PORT = 3005;

// Create server config
const serverConfig: {
	host: string;
	port: number;
	https?: { key: Buffer; cert: Buffer };
} = {
	host: '0.0.0.0',
	port: 5173
};

// Only enable HTTPS in development if certs exist
if (process.env.NODE_ENV === 'development') {
	try {
		serverConfig.https = {
			key: fs.readFileSync('./localhost-key.pem'),
			cert: fs.readFileSync('./localhost.pem')
		};
		console.log('Using HTTPS with local certificates');
	} catch {
		console.log('Running without HTTPS in development');
	}
}

export default defineConfig({
	plugins: [tailwindcss(), sveltekit(), svelteTesting()],
	server: {
		...serverConfig,
		// Add proxy configuration
		proxy: {
			// Proxy WebSocket requests to /ws/traccar
			'/ws/traccar': {
				// Target the backend server (likely running on localhost)
				target: `ws://localhost:${BACKEND_PORT}`,
				ws: true, // IMPORTANT: Enable WebSocket proxying
				secure: false, // Allow proxying from https dev server to http backend if needed
				changeOrigin: true // Recommended for virtual hosted sites
			}
			// Add proxy for any regular HTTP API calls if needed (example)
			// '/api': {
			// 	target: `http://localhost:${BACKEND_PORT}`,
			// 	secure: false,
			// 	changeOrigin: true
			// }
		}
	},
	test: {
		include: ['tests/**/*.{test,spec}.{js,ts}'],
		globals: true,
		environment: 'jsdom',
		setupFiles: ['./tests/setup.ts'],
		coverage: {
			provider: 'v8',
			reporter: ['text', 'html'],
			exclude: ['src/app.html']
		},
		alias: {
			$lib: path.resolve(__dirname, './src/lib'),
			$app: path.resolve(__dirname, './node_modules/@sveltejs/kit/src/runtime/app'),
			'$env/dynamic/private': path.resolve(__dirname, './tests/stubs/env-dynamic.ts'),
			'$env/dynamic/public': path.resolve(__dirname, './tests/stubs/env-dynamic.ts')
		},
		server: {
			deps: {
				inline: [/^svelte/]
			}
		}
	}
});
