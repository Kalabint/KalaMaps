import adapter from '@sveltejs/adapter-node';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';

const config = {
	preprocess: vitePreprocess(),
	kit: {
		adapter: adapter(),
		// Small stylesheets travel in the page: each as its own file is one more
		// request the first paint waits for. 4096 takes in the sheets' styles.
		inlineStyleThreshold: 4096,
		// A tab open across a deploy asks for the old build's hashed CSS, which is
		// gone (404: pages render unstyled). Once a new version is seen, the next
		// navigation is a full page load.
		version: { pollInterval: 30000 },
		// SvelteKit's own origin check is off ('*' replaces the deprecated
		// `checkOrigin: false`). It compares against the server-side origin, which
		// adapter-node derives as https://<Host> unless ORIGIN is set, and one fixed
		// ORIGIN cannot serve direct http and proxied https at once. The
		// replacement is the Origin == Host guard in src/hooks.server.ts
		// (src/lib/server/security/csrfGuard.ts), same request set, host-relative.
		csrf: {
			trustedOrigins: ['*']
		}
	}
};

export default config;
