import type { Handle, HandleServerError, RequestEvent, ResolveOptions } from '@sveltejs/kit';
import { redirect } from '@sveltejs/kit';
import { sequence } from '@sveltejs/kit/hooks';
import { logger } from '$lib/logger';
import { USER_PREFS_DEFAULTS } from '$lib/userPrefs';
import {
	cookieOptions,
	findSession,
	ownSessionCookie,
	sessionCookies
} from '$lib/server/security/session';
import { isCrossSiteForm } from '$lib/server/security/csrfGuard';
import { withBrowserPrefs } from '$lib/server/sharedPrefs';
import { redactToken } from '$lib/server/security/redactToken';
import { bearerKey } from '$lib/server/security/apiKeys';
import { keyAuth, keyRequired } from '$lib/server/security/apiKeyAuth';
import { MCP_ROUTE } from '$lib/server/api/catalog';
import { startDemoTaxi } from '$lib/server/demoTaxi';
import { startDevicePoller } from '$lib/server/devicePoller';
import { loadDriveRules } from '$lib/server/driveRules';
import { ensureSchema } from '$lib/server/storage/kalamapsDb';

// Module load = server startup. The tables first (the workers wait for them), then the
// background device-freshness poller (keeps km_devices.last_fixtime = the loader's
// catch-up target current); the poller is a no-op after the first call. The demo data's
// taxis go on sending, where there are any.
ensureSchema();
startDevicePoller();
startDemoTaxi();

/**
 * KalaMaps-owned session middleware.
 * Identity lives in km_users / km_sessions (kalamaps_db) — Traccar is not involved
 * in authentication. No per-user Traccar credential is held: the live WS relay
 * authenticates upstream with the connection's service token and filters km-side.
 *
 * Programs authenticate with an access key instead (security/apiKeyAuth.ts), which
 * replaces the session entirely: a request carrying one never falls back to the cookie.
 */

// Public routes that don't require authentication
// /api/osmand: the device's unique id is the credential (Traccar OsmAnd-port model).
const PUBLIC_ROUTES = [
	'/',
	'/login',
	'/auth/callback',
	'/auth/logout',
	'/auth/oidc',
	'/api/health',
	'/api/osmand'
];

// Public route SUBTREES (dynamic paths). Share tokens carry their own
// authorization: `/api/share-tokens*` authenticates via a Traccar bearer token,
// and `/tripshare/<token>*` is gated by the share token itself — neither uses a km session.
const PUBLIC_PREFIXES = ['/tripshare/', '/api/share-tokens'];

function isPublicRoute(pathname: string): boolean {
	if (PUBLIC_ROUTES.includes(pathname)) return true;
	return PUBLIC_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

/**
 * Data request (API/MVT/XHR) vs top-level page navigation. A page nav gets a
 * 303-to-login (the browser follows it, the user sees the login page). A data
 * request must NOT be 303'd — a fetch/tile follows the redirect and receives
 * login HTML, which fails silently (blank map). It gets a machine-readable 401
 * so the client can catch it and re-login instead of rendering garbage.
 *
 * `/api/` is the whole signal: every client XHR/tile call lives there
 * (`/api/v1/mvt/…`, `/api/live-bridge`, `/api/devices`, …). Deliberately NOT
 * sniffing Accept — SvelteKit's own client-navigation data loads (`__data.json`)
 * would match it and get 401'd instead of cleanly redirecting to login.
 */
function isDataRequest(event: RequestEvent): boolean {
	return event.url.pathname.startsWith('/api/');
}

/** 401 JSON for a data request; the client maps `session_expired` to re-login. */
function unauthorized(): Response {
	return new Response(JSON.stringify({ error: 'session_expired' }), {
		status: 401,
		headers: { 'content-type': 'application/json' }
	});
}

/**
 * Origin == Host for form posts (see csrfGuard.ts for why SvelteKit's own check is off).
 * Runs before auth so a cross-site login/setup/register post is refused too.
 */
const csrf: Handle = async ({ event, resolve }) => {
	if (isCrossSiteForm(event)) {
		logger.warn('Cross-site form post refused', {
			path: redactToken(event.url.pathname),
			origin: event.request.headers.get('origin') ?? ''
		});
		return new Response('Cross-site POST form submissions are forbidden', {
			status: 403,
			headers: { 'content-type': 'text/plain' }
		});
	}
	return resolve(event);
};

/**
 * Fills app.html's `data-theme` and `data-map` from the user's preferences. locals.user
 * is read when the page renders; without one (public routes) the defaults apply.
 */
function themed(event: RequestEvent): ResolveOptions {
	return {
		transformPageChunk: ({ html }) => {
			const prefs = event.locals.user?.prefs ?? USER_PREFS_DEFAULTS;
			return html.replace('%km.theme%', prefs.theme).replace('%km.map%', prefs.mapLook);
		}
	};
}

const auth: Handle = async ({ event, resolve }) => {
	const { url, cookies } = event;

	const key = bearerKey(event.request);
	if (key !== null) return keyAuth(event, resolve, key);
	// The MCP server takes a key and nothing else.
	if (event.route?.id === MCP_ROUTE) return keyRequired();

	if (isPublicRoute(url.pathname)) {
		return resolve(event, themed(event));
	}

	const candidates = sessionCookies(event);
	if (!candidates.length) {
		logger.warn('No session', { path: redactToken(url.pathname), data: isDataRequest(event) });
		if (isDataRequest(event)) return unauthorized();
		throw redirect(303, `/?redirect=${encodeURIComponent(url.pathname + url.search)}`);
	}

	let session;
	try {
		session = await findSession(candidates.map((c) => c.value));
	} catch (err) {
		logger.error('Session validation error', {
			error: err instanceof Error ? err.message : String(err)
		});
		if (isDataRequest(event)) {
			return new Response(JSON.stringify({ error: 'auth_unavailable' }), {
				status: 503,
				headers: { 'content-type': 'application/json' }
			});
		}
		throw redirect(
			303,
			`/?error=${encodeURIComponent('Authentication is temporarily unavailable')}`
		);
	}

	if (!session) {
		// Only this address's cookie: another name may be another KalaMaps's session.
		const own = ownSessionCookie(event);
		if (candidates.some((c) => c.name === own)) cookies.delete(own, cookieOptions(event));
		if (isDataRequest(event)) return unauthorized();
		throw redirect(303, `/?redirect=${encodeURIComponent(url.pathname + url.search)}`);
	}

	const user = withBrowserPrefs(event, session.user);
	event.locals.user = user;
	event.locals.sessionToken = session.token;

	logger.debug('User authenticated', {
		userId: user.id,
		username: user.username,
		path: url.pathname
	});

	return resolve(event, themed(event));
};

/**
 * Content types gzipped on the way out; streamed types and already-compressed
 * binaries pass untouched. Vector tiles are binary but repetitive protobuf.
 */
const COMPRESSIBLE =
	/^(application\/(json|javascript|xml|geo\+json|x-protobuf|x-ndjson)|text\/(?!event-stream)|image\/svg\+xml)/;
/** Bytes below which gzip is skipped, when the length is known. */
const MIN_GZIP_BYTES = 1024;

const gzip: Handle = async ({ event, resolve }) => {
	const res = await resolve(event);
	const type = res.headers.get('content-type') ?? '';
	const length = Number(res.headers.get('content-length') ?? Infinity);
	if (
		!res.body ||
		event.request.method === 'HEAD' ||
		res.headers.has('content-encoding') ||
		!COMPRESSIBLE.test(type) ||
		length < MIN_GZIP_BYTES ||
		!/\bgzip\b/.test(event.request.headers.get('accept-encoding') ?? '')
	)
		return res;
	const headers = new Headers(res.headers);
	headers.set('content-encoding', 'gzip');
	headers.delete('content-length');
	headers.append('vary', 'Accept-Encoding');
	return new Response(res.body.pipeThrough(new CompressionStream('gzip')), {
		status: res.status,
		statusText: res.statusText,
		headers
	});
};

/** Puts the drive rules of the settings in force before anything reads them. */
const rules: Handle = async ({ event, resolve }) => {
	await loadDriveRules();
	return resolve(event);
};

export const handle = sequence(csrf, gzip, rules, auth);

/**
 * Same line as SvelteKit's default error logging, with share tokens masked in the
 * path (the default prints event.url.pathname raw). Returns nothing, so the message
 * the client sees is unchanged.
 */
export const handleError: HandleServerError = ({ error, event, status }) => {
	const head = `[${status}] ${event.request.method} ${redactToken(event.url.pathname)}`;
	console.error(
		status === 404 ? head : `${head}\n${error instanceof Error ? error.stack : String(error)}`
	);
};
