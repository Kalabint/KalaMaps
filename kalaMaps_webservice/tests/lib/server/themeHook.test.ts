import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

vi.mock('$lib/server/storage/kalamapsDb', () => ({ ensureSchema: vi.fn(), kmQuery: vi.fn() }));
vi.mock('$lib/server/devicePoller', () => ({ startDevicePoller: vi.fn() }));
vi.mock('$lib/server/demoTaxi', () => ({ startDemoTaxi: vi.fn() }));
// The real sequence() needs SvelteKit's request store; only auth fills the page.
vi.mock('@sveltejs/kit/hooks', () => ({ sequence: (...h: unknown[]) => h.at(-1) }));

import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { handle } from '../../../src/hooks.server';

const APP_HTML = readFileSync('src/app.html', 'utf8');

/** Runs the hook and returns app.html as it would render it. */
async function page(path: string, storedPrefs?: unknown): Promise<string> {
	vi.mocked(kmQuery).mockResolvedValue({
		rowCount: 1,
		rows: [{ id: '1', username: 'u', prefs: storedPrefs }]
	} as never);
	const url = new URL(`http://192.0.2.10:27155${path}`);
	const event = {
		url,
		request: new Request(url),
		cookies: {
			get: () => undefined,
			getAll: () => (storedPrefs === undefined ? [] : [{ name: 'km_session', value: 'token' }]),
			delete: vi.fn()
		},
		locals: {}
	};
	const res = await handle({
		event: event as never,
		resolve: async (_, opts) =>
			new Response(await opts!.transformPageChunk!({ html: APP_HTML, done: true }))
	});
	return res.text();
}

const theme = (html: string) => /<html [^>]*data-theme="([^"]*)"/.exec(html)?.[1];

describe('data-theme of a rendered page', () => {
	it('is dark without a user, with no placeholder left', async () => {
		for (const path of ['/', '/login', '/tripshare/abc']) {
			const html = await page(path);
			expect(theme(html)).toBe('dark');
			expect(html).not.toContain('%km.');
		}
	});

	it("is the user's stored value", async () => {
		for (const t of ['dark', 'auto', 'bright']) {
			const html = await page('/map', { theme: t });
			expect(theme(html)).toBe(t);
			expect(html).not.toContain('%km.');
		}
	});

	it('carries the map mode beside it, like the app unless stored', async () => {
		const map = (html: string) => /<html [^>]*data-map="([^"]*)"/.exec(html)?.[1];
		expect(map(await page('/login'))).toBe('app');
		expect(map(await page('/map', { mapLook: 'bright' }))).toBe('bright');
		expect(map(await page('/map', { mapLook: '"><script>' }))).toBe('app');
	});

	it('is dark for a user without the key or with an unknown value', async () => {
		expect(theme(await page('/map', {}))).toBe('dark');
		expect(theme(await page('/map', { theme: '"><script>' }))).toBe('dark');
	});
});
