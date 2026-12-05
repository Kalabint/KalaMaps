import adapter from '@sveltejs/adapter-node';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';

const config = {
	preprocess: vitePreprocess(),
	kit: {
		adapter: adapter(),
		// A tab open across a deploy asks for the old build's hashed CSS, which is
		// gone (404: pages render unstyled). Once a new version is seen, the next
		// navigation is a full page load.
		version: { pollInterval: 30000 },
		// Origin check off: behind a reverse proxy without ORIGIN/PROTOCOL_HEADER the
		// server's own origin is not the browser's, and every form POST would be refused.
		// '*' is the replacement for the deprecated `checkOrigin: false`, same behaviour.
		csrf: {
			trustedOrigins: ['*']
		}
	}
};

export default config;
