import { describe, expect, it, vi } from 'vitest';

vi.mock('$lib/server/storage/kalamapsDb', () => ({
	ensureSchema: vi.fn(),
	kmQuery: vi.fn(),
	kmQueryLong: vi.fn(),
	kmTransaction: vi.fn()
}));

import { ENDPOINTS, keyMayCall } from '$lib/server/api/catalog';
import { openApiDocument, urlPath } from '$lib/server/api/openapi';

const MODULES = import.meta.glob<Record<string, unknown>>('../../../../src/routes/**/+server.ts');
const moduleOf = (route: string) => MODULES[`../../../../src/routes${route}/+server.ts`];

describe('the list of what a key may call', () => {
	it.each(ENDPOINTS.map((e) => [e.method, e.route] as const))(
		'%s %s is a handler that exists',
		async (method, route) => {
			const load = moduleOf(route);
			expect(load, route).toBeDefined();
			expect(typeof (await load())[method]).toBe('function');
		}
	);

	it('opens no other method of a listed route', async () => {
		for (const route of new Set(ENDPOINTS.map((e) => e.route))) {
			const exported = Object.keys(await moduleOf(route)());
			const listed = ENDPOINTS.filter((e) => e.route === route).map((e) => e.method as string);
			for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'fallback', ...exported]) {
				if (listed.includes(method)) continue;
				expect(keyMayCall(method, route, { kind: 'health' }), `${method} ${route}`).toBe(false);
			}
		}
	});

	it('names each path parameter of its route', () => {
		for (const e of ENDPOINTS) {
			const inRoute = [...e.route.matchAll(/\[([^\]]+)\]/g)].map((m) => m[1]);
			expect((e.path ?? []).map((p) => p.name)).toEqual(inRoute);
		}
	});

	it('names every query parameter the listed handlers read by name', async () => {
		const { readFileSync } = await import('node:fs');
		for (const e of ENDPOINTS.filter((x) => x.method === 'GET')) {
			const src = readFileSync(`src/routes${e.route}/+server.ts`, 'utf8');
			const read = [...src.matchAll(/searchParams\.get\('([\w]+)'\)/g)].map((m) => m[1]);
			// and through a helper of the same file, `num(url, 'lat')` or `num('lat')`
			const helpers = src.matchAll(
				/(?:function (\w+)|const (\w+) = )\((?:url: URL, )?(\w+): string(?:(?!\n\t?\}).)*?searchParams\.get\(\3\)/gs
			);
			for (const [, fn, arrow] of helpers) {
				const calls = new RegExp(`\\b${fn ?? arrow}\\((?:[\\w.]*url, )?'(\\w+)'`, 'g');
				read.push(...[...src.matchAll(calls)].map((m) => m[1]));
			}
			const named = (e.query ?? []).map((p) => p.name);
			for (const name of read) expect(named, `${e.route} ${name}`).toContain(name);
		}
	});
});

describe('openapi.json', () => {
	const doc = openApiDocument();

	it('has one operation per listed endpoint and nothing else', () => {
		const ops = Object.entries(doc.paths).flatMap(([p, m]) =>
			Object.keys(m).map((k) => `${k.toUpperCase()} ${p}`)
		);
		expect(doc.openapi).toBe('3.1.0');
		expect(ops.sort()).toEqual(ENDPOINTS.map((e) => `${e.method} ${urlPath(e.route)}`).sort());
		expect(ops).toContain('GET /api/devices/{id}/last');
		expect(ops.some((o) => o.includes('(') || o.includes('['))).toBe(false);
	});

	it('marks required parameters and body fields', () => {
		const drives = doc.paths['/api/drives'].get as ReturnType<typeof JSON.parse>;
		expect(
			drives.parameters.filter((p: { required: boolean }) => p.required).map((p: never) => p['name'])
		).toEqual(['device', 'from', 'to']);
		const eta = doc.paths['/api/route-eta'].post as ReturnType<typeof JSON.parse>;
		expect(eta.requestBody.content['application/json'].schema.required).toEqual(['coords']);
	});
});
