/** The OpenAPI 3.1 description, made from the list of what a key may call (catalog.ts). */
import { ENDPOINTS, MCP_ROUTE, type Endpoint, type Fields, type Param } from './catalog';

/** "/(protected)/api/devices/[id]/last" -> "/api/devices/{id}/last". */
export function urlPath(route: string): string {
	return route.replace(/\/\([^)]*\)/g, '').replace(/\[([^\]]+)\]/g, '{$1}');
}

function answerSchema(a: Fields | [Fields] | string): Record<string, unknown> {
	if (typeof a === 'string') return { type: 'string', description: a };
	if (Array.isArray(a)) return { type: 'array', items: answerSchema(a[0]) };
	return {
		type: 'object',
		properties: Object.fromEntries(
			Object.entries(a).map(([k, v]) => [
				k,
				typeof v === 'string' ? { description: v } : answerSchema(v)
			])
		)
	};
}

const paramSchema = (p: Param) =>
	p.type === 'array' ? { type: 'array', items: {} } : { type: p.type };

const parameter = (where: 'path' | 'query') => (p: Param) => ({
	name: p.name,
	in: where,
	required: !!p.required,
	description: p.description,
	schema: paramSchema(p)
});

function operation(e: Endpoint) {
	const required = e.body?.filter((p) => p.required).map((p) => p.name);
	const content = e.media ?? 'application/json';
	return {
		summary: e.summary,
		security: e.route === MCP_ROUTE ? [{ accessKey: [] }] : [{ accessKey: [] }, { session: [] }],
		parameters: [
			...(e.path ?? []).map(parameter('path')),
			...(e.query ?? []).map(parameter('query'))
		],
		...(e.body && {
			requestBody: {
				required: true,
				content: {
					'application/json': {
						schema: {
							type: 'object',
							required,
							properties: Object.fromEntries(
								e.body.map((p) => [p.name, { ...paramSchema(p), description: p.description }])
							)
						}
					}
				}
			}
		}),
		responses: {
			'200': {
				description: 'OK',
				content: {
					[content]: {
						schema: e.media
							? { type: 'string', description: String(e.answer) }
							: answerSchema(e.answer)
					}
				}
			},
			'401': { description: 'No session, or an unknown or expired key' },
			'403': { description: 'Not open to this key or account' },
			'429': { description: 'Too many requests with a key; see Retry-After' }
		}
	};
}

export function openApiDocument() {
	const paths: Record<string, Record<string, unknown>> = {};
	for (const e of ENDPOINTS) {
		(paths[urlPath(e.route)] ??= {})[e.method.toLowerCase()] = operation(e);
	}
	return {
		openapi: '3.1.0',
		info: {
			title: 'KalaMaps',
			version: '1',
			description:
				'Read access to KalaMaps for programs. Send an access key as "Authorization: Bearer kmk_..." (Settings, Access keys). A key reads what its owner may see. Speeds are km/h, distances metres unless named otherwise. Statistics per H3 cell are made from all devices of the installation, not only those the key\'s owner may see.'
		},
		servers: [{ url: '/' }],
		components: {
			securitySchemes: {
				accessKey: { type: 'http', scheme: 'bearer' },
				session: {
					type: 'apiKey',
					in: 'cookie',
					name: 'km_session',
					description: 'Set as km_session_<port> when the address has a port.'
				}
			}
		},
		paths
	};
}
