// Shared by the SvelteKit app (via $lib) and the raw-node WS relay
// (src/server.ts, compiled by plain tsc) — keep this module dependency-free:
// no $lib / $env imports resolve in the relay's tsc build.

/**
 * Identity cookie (DB-backed km_sessions). BOTH local and OIDC logins carry it;
 * defined here (dependency-free) so the raw-node WS relay can gate on it too. It
 * is the sole credential the relay checks — no Traccar token is held anymore.
 */
export const SESSION_COOKIE = 'km_session';
