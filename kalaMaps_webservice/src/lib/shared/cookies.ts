// Shared by the SvelteKit app (via $lib) and the raw-node WS relay
// (src/server.ts, compiled by plain tsc) — keep this module dependency-free:
// no $lib / $env imports resolve in the relay's tsc build.

/**
 * Identity cookie (DB-backed km_sessions). BOTH local and OIDC logins carry it;
 * defined here (dependency-free) so the raw-node WS relay can gate on it too. It
 * is the sole credential the relay checks: no Traccar token is held.
 *
 * A browser keeps cookies by host name, not by port, so each KalaMaps at one host
 * needs its own name: the port of the address is part of it.
 */
export const SESSION_COOKIE = 'km_session';

/** Most session cookies one request is looked up with. */
export const MAX_SESSION_COOKIES = 10;

const SESSION_NAME = /^km_session(_\d{1,5})?$/;

/** The name a login sets; `host` is the host[:port] the browser addressed. */
export function sessionCookieName(host: string | undefined): string {
	const port = /:(\d{1,5})$/.exec(host ?? '')?.[1];
	return port ? `${SESSION_COOKIE}_${port}` : SESSION_COOKIE;
}

/**
 * The cookies that may hold this instance's session, the one named for `host` first.
 * Every port's name counts, as a proxy can hand page and socket different hosts; the
 * database tells which of them is its own.
 */
export function sessionCandidates(
	cookies: readonly { name: string; value: string }[],
	host: string | undefined
): { name: string; value: string }[] {
	const own = sessionCookieName(host);
	return cookies
		.filter((c) => c.value !== '' && SESSION_NAME.test(c.name))
		.sort((a, b) => Number(b.name === own) - Number(a.name === own))
		.slice(0, MAX_SESSION_COOKIES);
}
