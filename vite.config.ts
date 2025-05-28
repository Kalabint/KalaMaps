import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig, loadEnv } from 'vite';

// Explicitly type the parameter object and its mode property
export default defineConfig(({ mode }: { mode: string }) => {
	// Load env variables based on mode (development/production)
	// This makes .env variables available in this config file
	// const env = loadEnv(mode, process.cwd(), ''); // No longer needed here

	// Construct Traccar URLs from loaded env vars - No longer needed here
	// const traccarBaseUrl = env.PUBLIC_TRACCAR_BASE_URL || 'http://localhost:8082'; 
	// let traccarWsUrl = '';
	// let traccarHttpUrl = '';

	// try { ... } catch (e) { ... } // Parsing logic no longer needed here

	return {
		plugins: [sveltekit()],
		test: {
			include: ['src/**/*.{test,spec}.{js,ts}']
		},
		// Remove the entire server block
		// server: {
		// 	proxy: {
		// 		// Proxy WebSocket requests targeted at /api/socket
		// 		'/api/socket': {
		// 			target: traccarWsUrl + '/api/socket',
		// 			ws: true, // Enable WebSocket proxying
		// 			changeOrigin: true, // Recommended
		// 			secure: false, // Set to true if target uses 'wss://'
		// 			logLevel: 'debug'
		// 		},
		// 		// Proxy regular HTTP API requests targeted at /api/* (excluding /api/socket)
		// 		'/api': {
		// 			 target: traccarHttpUrl,
		// 			 changeOrigin: true, // Recommended
		// 			 // No rewrite needed if paths match (/api -> /api)
		// 			 // Ensure this doesn't conflict with SvelteKit's own /api routes
		// 			 logLevel: 'debug'
		// 		}
		// 	}
		// }
	};
}); 