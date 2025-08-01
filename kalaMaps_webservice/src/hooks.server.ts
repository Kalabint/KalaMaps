

/**
 * SvelteKit server-side hooks.
 *
 * Note: Global session verification has been removed from this file.
 * Authentication and authorization are now handled by the `(protected)` layout
 * in `src/routes/(protected)/+layout.server.ts`.
 *
 * This ensures that only protected routes trigger session verification,
 * centralizing the logic and preventing unnecessary checks on public pages.
 */

// This file is intentionally left simple. If you need to add other global
// hooks (like logging, theming, etc.), you can do so here. For now,
// we export an empty handle function or nothing at all, as auth is handled
// at the layout level.

// You can leave this file empty or with just the comment block if no hooks are needed.
// export const handle: Handle = async ({ event, resolve }) => {
// 	// ... other non-auth hooks
// 	return resolve(event);
// };
