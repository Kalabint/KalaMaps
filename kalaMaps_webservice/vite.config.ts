import { svelteTesting } from '@testing-library/svelte/vite';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';
import fs from 'fs'; // Import the fs module

// Define certificate paths (adjust filenames if mkcert created different ones)
const certPath = './192.0.2.10+3.pem';
const keyPath = './192.0.2.10+3-key.pem';

export default defineConfig({
	plugins: [sveltekit(), svelteTesting()],
	server: {
		host: '0.0.0.0',
		port: 5173,
		https: {
			key: fs.readFileSync(keyPath),
			cert: fs.readFileSync(certPath)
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
			'$lib': './src/lib',
			'$app': './node_modules/@sveltejs/kit/src/runtime/app'
		},
		deps: {
			inline: [/^svelte/]
		}
	}
});
