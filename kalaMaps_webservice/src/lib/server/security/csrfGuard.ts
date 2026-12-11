import { requestHost } from './requestIdentity';

/**
 * Form CSRF guard, replacing SvelteKit's own origin check (off in svelte.config.js:
 * it compares against the server-side origin, which is https://<Host> for a direct
 * LAN request and so refuses every form POST there). This one compares the Origin
 * header's host:port with the Host the browser addressed (X-Forwarded-Host through a
 * trusted proxy), which is right for both access paths.
 *
 * Applies to every state-changing method. Only application/json skips the check: a
 * browser must preflight that type cross-origin, and the app answers no CORS. Every
 * other type is checked, none included, because a browser can send them without a
 * preflight: forms, sendBeacon or a no-cors fetch with a typeless or byte body, and
 * types the browser makes up itself (<a ping> sends text/ping, CSP reports
 * application/csp-report), all with the SameSite=Lax cookie. A Bearer token also skips
 * it: a browser cannot add one to a cross-site request, and the share-token API reads
 * its body as JSON whatever type the client labelled it with. Other Authorization
 * schemes (cached Basic or Negotiate credentials) do not.
 */
// The trailing-slash form is exempt too: the router would 308 it to the bare path.
const OSMAND_PATHS = new Set(['/api/osmand', '/api/osmand/']);
const STATE_CHANGING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

type Event = { request: Request; getClientAddress: () => string };

/** True when the request must be refused with 403. */
export function isCrossSiteForm(event: Event): boolean {
	const { request } = event;
	if (!STATE_CHANGING.has(request.method)) return false;
	// The phone-app receiver: no cookie session, the device id is the credential, so there is nothing to forge.
	if (OSMAND_PATHS.has(new URL(request.url).pathname)) return false;
	if (/^bearer\s/i.test(request.headers.get('authorization') ?? '')) return false;
	const type = (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
	if (type === 'application/json') return false;

	const origin = request.headers.get('origin');
	if (!origin) return true;
	try {
		return new URL(origin).host.toLowerCase() !== requestHost(event);
	} catch {
		return true;
	}
}
