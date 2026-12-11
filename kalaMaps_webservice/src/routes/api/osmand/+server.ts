import type { RequestHandler } from '@sveltejs/kit';
import { logger } from '$lib/logger';
import { rateLimit, rateUncount } from '$lib/server/security/rateLimiter';
import { clientKey } from '$lib/server/security/requestIdentity';
import { ingest, parseJson, parseQuery, ParseError, StoreError } from '$lib/server/osmand';

/**
 * OsmAnd-protocol receiver (GET query, form POST, Transistorsoft JSON POST). Public in
 * hooks.server.ts: the device's unique id is the credential, like Traccar's OsmAnd port.
 * Replies carry an empty body; 200 only after the commit. The cap equals adapter-node's
 * default BODY_SIZE_LIMIT (512 KB, which rejects larger bodies first): JSON parsing is
 * synchronous and blocks the event loop for every UI user, and a 50-fix batch is ~20 KB.
 */
const MAX_BODY = 512 * 1024;

/**
 * Per client address (IPv6 by /64): 300 refused requests (unparseable, unknown or disabled
 * device) per 10 minutes, then 429 for everything from that address until the window ends,
 * accepted fixes included. Every request is counted at the gate, before any await, so a
 * parallel burst sees its own earlier members and cannot reach the DB past the cap; the
 * count is given back when the request ends 200 (accepted) or 503 (our fault). Accepted
 * requests thus net to zero, so a phone with an enabled device cannot reach the cap; a
 * phone waiting for its device to be enabled retries well below 0.5 requests a second.
 * Unique ids are often IMEIs, so this is what slows id guessing.
 */
const REFUSED_MAX = 300;
const REFUSED_WINDOW_MS = 10 * 60_000;

const reply = (status: number) => new Response(null, { status });

const handle =
	(hasBody: boolean): RequestHandler =>
	async (event) => {
		const { request, url } = event;
		const key = clientKey(event);
		const wait = rateLimit('osmand-refused', key, REFUSED_MAX, REFUSED_WINDOW_MS);
		if (wait > 0)
			return new Response(null, {
				status: 429,
				headers: { 'Retry-After': String(wait), 'Cache-Control': 'no-store' }
			});
		const refused = reply; // already counted at the gate
		const uncounted = (status: number) => {
			rateUncount('osmand-refused', key);
			return reply(status);
		};
		let uid: string;
		let fixes;
		let isJson = false;
		try {
			let body = new Uint8Array(0);
			if (hasBody) {
				const declared = Number(request.headers.get('content-length') ?? 0);
				if (!Number.isFinite(declared) || declared < 0 || declared > MAX_BODY) return refused(413);
				body = new Uint8Array(await request.arrayBuffer());
				if (body.length > MAX_BODY) return refused(413);
			}
			const ctype = (request.headers.get('content-type') ?? '').toLowerCase();
			isJson = hasBody && ctype.startsWith('application/json');
			if (isJson) {
				const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body);
				[uid, fixes] = parseJson(JSON.parse(text));
			} else {
				// form body only when the query is empty
				const qs = url.search || (hasBody ? new TextDecoder('utf-8').decode(body) : '');
				[uid, fixes] = parseQuery(new URLSearchParams(qs));
			}
		} catch (e) {
			// ParseError, bad JSON/UTF-8, stack depth, aborted upload: all client faults
			if (!(e instanceof ParseError) && !(e instanceof SyntaxError) && !(e instanceof TypeError))
				logger.warn('osmand: request rejected', {
					error: e instanceof Error ? e.message : String(e)
				});
			return refused(400);
		}
		try {
			const result = await ingest(uid, fixes);
			if (result === 'ok') return uncounted(200);
			// unknown or disabled: 4xx so the client keeps its buffer
			return refused(isJson ? 404 : 400);
		} catch (e) {
			if (!(e instanceof StoreError))
				logger.error('osmand: unexpected ingest failure', {
					error: e instanceof Error ? e.message : String(e)
				});
			return uncounted(503);
		}
	};

export const GET = handle(false);
export const POST = handle(true);
