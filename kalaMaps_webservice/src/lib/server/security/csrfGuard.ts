import { requestHost } from './requestIdentity';

/**
 * Form CSRF guard, replacing SvelteKit's own origin check (off in svelte.config.js:
 * it compares against the server-side origin, which is https://<Host> for a direct
 * LAN request and so refuses every form POST there). This one compares the Origin
 * header's host:port with the Host the browser addressed (X-Forwarded-Host through a
 * trusted proxy), which is right for both access paths.
 *
 * Applies to the same requests SvelteKit's check does: state-changing methods with a
 * form content type, or none. A non-safelisted type (application/json) passes: a browser
 * must preflight it, and the app answers no CORS. No Content-Type is checked like a form:
 * sendBeacon or a no-cors fetch with a typeless Blob or byte body sends exactly that
 * cross-origin without a preflight. Anything carrying an Authorization
 * header: a browser cannot add one to a cross-site form, and the bearer share-token
 * API reads its body as JSON whatever content type the client labelled it with.
 */
const FORM_TYPES = new Set([
	'application/x-www-form-urlencoded',
	'multipart/form-data',
	'text/plain'
]);
const STATE_CHANGING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

type Event = { request: Request; getClientAddress: () => string };

/** True when the request must be refused with 403. */
export function isCrossSiteForm(event: Event): boolean {
	const { request } = event;
	if (!STATE_CHANGING.has(request.method)) return false;
	if (request.headers.has('authorization')) return false;
	const type = (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
	if (type !== '' && !FORM_TYPES.has(type)) return false;

	const origin = request.headers.get('origin');
	if (!origin) return true;
	try {
		return new URL(origin).host.toLowerCase() !== requestHost(event);
	} catch {
		return true;
	}
}
