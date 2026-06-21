// Shared by the SvelteKit app (via $lib) and the raw-node WS relay
// (src/server.ts, compiled by plain tsc) — keep this module dependency-free:
// no $lib / $env imports resolve in the relay's tsc build.

/**
 * Data-plane credential for OIDC sessions (Traccar WS relay, map defaults).
 * Grants no identity — the km_session cookie is the identity.
 */
export const TRACCAR_TOKEN_COOKIE = 'traccar_token';

/**
 * Identity cookie (DB-backed km_sessions). BOTH local and OIDC logins carry it;
 * defined here (dependency-free) so the raw-node WS relay can gate on it too.
 */
export const SESSION_COOKIE = 'km_session';
