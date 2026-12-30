import { json, type RequestEvent } from '@sveltejs/kit';
import { fail, handleMessage, type McpReply } from '$lib/server/api/mcp';
import { observationsWait } from '$lib/server/security/apiKeyAuth';
import { requestHost } from '$lib/server/security/requestIdentity';

/**
 * POST /api/mcp: the MCP server (lib/server/api/mcp.ts). Access keys only, which the
 * hooks have checked by the time a request is here. Its tools call the endpoints of
 * this app with the caller's own Authorization header, so scope, rules and the list
 * of what a key may read apply to them unchanged.
 */
export async function POST(event: RequestEvent) {
	const origin = event.request.headers.get('origin');
	// A web page on another host must not talk to this server (DNS rebinding).
	if (origin !== null && originHost(origin) !== requestHost(event)) {
		return send(fail(403, null, -32600, 'Origin not allowed'));
	}

	let message: unknown;
	try {
		message = await event.request.json();
	} catch {
		return send(fail(400, null, -32700, 'Parse error'));
	}

	const authorization = event.request.headers.get('authorization') ?? '';
	return send(
		await handleMessage(message, event.request.headers, async (path, body) => {
			// Counted here: the hooks do not count a request made inside another.
			const reads = path.startsWith('/api/observations?');
			const wait = reads && event.locals.apiKey ? observationsWait(event.locals.apiKey.id) : 0;
			if (wait) {
				return { status: 429, data: { message: `Too many requests. Try again in ${wait} s.` } };
			}
			const res = await event.fetch(path, {
				method: body === undefined ? 'GET' : 'POST',
				headers: {
					authorization,
					accept: 'application/json',
					...(body !== undefined && { 'content-type': 'application/json' })
				},
				body: body === undefined ? undefined : JSON.stringify(body)
			});
			// NDJSON stays text: parsed, a long integer of the attributes would lose digits.
			const data = res.headers.get('content-type')?.startsWith('application/x-ndjson')
				? await res.text()
				: await res.json().catch(() => null);
			return { status: res.status, data };
		})
	);
}

function originHost(origin: string): string | null {
	try {
		return new URL(origin).host.toLowerCase();
	} catch {
		return null;
	}
}

function send({ status, body }: McpReply): Response {
	return body === null ? new Response(null, { status }) : json(body, { status });
}
