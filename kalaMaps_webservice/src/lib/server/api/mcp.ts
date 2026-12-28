/**
 * Model Context Protocol over streamable HTTP, tools only, stateless: every POST is
 * one JSON-RPC message answered with JSON, no stream and no session id.
 *
 * Two eras share the URL. 2026-07-28 sends its version and capabilities in every
 * request's params._meta and mirrors method and tool name in headers; the revisions
 * before it open with `initialize`. A request is read by which of the two it carries.
 * 2025-03-26 is not offered: it requires JSON-RPC batches.
 */
import { TOOLS, callTool, type ApiCall } from './mcpTools';

export const MODERN_VERSION = '2026-07-28';
export const LEGACY_VERSIONS = ['2025-11-25', '2025-06-18'];

const SERVER_INFO = { name: 'kalamaps', version: '1.0.0' };
const INSTRUCTIONS =
	'KalaMaps holds GPS history. All tools only read. A device is named "serverId:deviceId": call list_devices first. Times are ISO 8601 with an offset.';
const META = 'io.modelcontextprotocol/';
const CACHE = { ttlMs: 3_600_000, cacheScope: 'private' };

export interface McpReply {
	status: number;
	/** null: no body (an accepted notification). */
	body: Record<string, unknown> | null;
}

type Id = string | number;
type Obj = Record<string, unknown>;

const isObject = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

const ok = (id: Id, result: Obj): McpReply => ({
	status: 200,
	body: { jsonrpc: '2.0', id, result }
});

export function fail(
	status: number,
	id: Id | null,
	code: number,
	message: string,
	data?: Obj
): McpReply {
	return {
		status,
		body: {
			jsonrpc: '2.0',
			...(id !== null && { id }),
			error: { code, message, ...(data && { data }) }
		}
	};
}

/** A header value, which a client may send as =?base64?...?= when it is not plain ASCII. */
function headerValue(raw: string | null): string | null {
	const m = raw && /^=\?base64\?([A-Za-z0-9+/=]*)\?=$/.exec(raw);
	return m ? Buffer.from(m[1], 'base64').toString('utf8') : raw;
}

export async function handleMessage(
	message: unknown,
	headers: Headers,
	api: ApiCall
): Promise<McpReply> {
	if (Array.isArray(message)) return fail(400, null, -32600, 'Batches are not supported');
	if (!isObject(message) || message.jsonrpc !== '2.0') {
		return fail(400, null, -32600, 'Not a JSON-RPC 2.0 message');
	}
	const { id, method, params = {} } = message;
	if (typeof method !== 'string') {
		// A client's answer to a request: nothing was asked, nothing to do.
		return 'result' in message || 'error' in message
			? { status: 202, body: null }
			: fail(400, null, -32600, 'No method');
	}
	// A notification: accepted, never answered.
	if (!('id' in message)) return { status: 202, body: null };
	if (typeof id !== 'string' && typeof id !== 'number') {
		return fail(400, null, -32600, 'id must be a string or a number');
	}
	if (!isObject(params)) return fail(400, id, -32602, 'params must be an object');

	const version = headers.get('mcp-protocol-version');
	const meta = isObject(params._meta) ? params._meta : {};
	return meta[META + 'protocolVersion'] !== undefined || version === MODERN_VERSION
		? modern(id, method, params, meta, headers, api)
		: legacy(id, method, params, version, api);
}

async function modern(
	id: Id,
	method: string,
	params: Obj,
	meta: Obj,
	headers: Headers,
	api: ApiCall
): Promise<McpReply> {
	const asked = meta[META + 'protocolVersion'];
	if (typeof asked !== 'string' || !isObject(meta[META + 'clientCapabilities'])) {
		return fail(400, id, -32602, 'params._meta needs protocolVersion and clientCapabilities');
	}
	const mismatch = (header: string) =>
		fail(400, id, -32020, `Header mismatch: ${header} is missing or differs from the body`);
	if (headers.get('mcp-protocol-version') !== asked) return mismatch('MCP-Protocol-Version');
	if (headers.get('mcp-method') !== method) return mismatch('Mcp-Method');
	if (method === 'tools/call' && headerValue(headers.get('mcp-name')) !== params.name) {
		return mismatch('Mcp-Name');
	}
	if (asked !== MODERN_VERSION) {
		return fail(400, id, -32022, 'Unsupported protocol version', {
			supported: [MODERN_VERSION, ...LEGACY_VERSIONS],
			requested: asked
		});
	}

	const complete = (result: Obj) =>
		ok(id, {
			resultType: 'complete',
			...result,
			_meta: { [META + 'serverInfo']: SERVER_INFO }
		});
	switch (method) {
		case 'server/discover':
			return complete({
				supportedVersions: [MODERN_VERSION],
				capabilities: { tools: {} },
				instructions: INSTRUCTIONS,
				...CACHE
			});
		case 'tools/list':
			return complete({ tools: TOOLS, ...CACHE });
		case 'tools/call':
			return toolCall(id, params, api, complete);
		default:
			return fail(404, id, -32601, `Method not found: ${method}`);
	}
}

async function legacy(
	id: Id,
	method: string,
	params: Obj,
	version: string | null,
	api: ApiCall
): Promise<McpReply> {
	// initialize negotiates the version in its body; the header comes after it.
	if (method === 'initialize') {
		const asked = params.protocolVersion;
		return ok(id, {
			protocolVersion:
				typeof asked === 'string' && LEGACY_VERSIONS.includes(asked) ? asked : LEGACY_VERSIONS[0],
			capabilities: { tools: {} },
			serverInfo: SERVER_INFO,
			instructions: INSTRUCTIONS
		});
	}
	if (version !== null && !LEGACY_VERSIONS.includes(version)) {
		return fail(400, id, -32600, `Unsupported MCP-Protocol-Version: ${version}`);
	}
	switch (method) {
		case 'ping':
			return ok(id, {});
		case 'tools/list':
			return ok(id, { tools: TOOLS });
		case 'tools/call':
			return toolCall(id, params, api, (result) => ok(id, result));
		default:
			return fail(200, id, -32601, `Method not found: ${method}`);
	}
}

async function toolCall(
	id: Id,
	params: Obj,
	api: ApiCall,
	reply: (result: Obj) => McpReply
): Promise<McpReply> {
	const { name, arguments: args = {} } = params;
	if (typeof name !== 'string' || !TOOLS.some((t) => t.name === name)) {
		return fail(200, id, -32602, `Unknown tool: ${String(name)}`);
	}
	if (!isObject(args)) return fail(200, id, -32602, 'arguments must be an object');
	return reply(await callTool(name, args, api));
}
