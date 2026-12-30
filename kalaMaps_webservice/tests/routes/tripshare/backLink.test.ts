import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/svelte';

// The way back from a share page into the app: only for a valid session.
let row: Record<string, unknown> | null = null;
let over = false;
vi.mock('$lib/server/security/shareToken', () => ({
	validateShareToken: vi.fn(async () => row),
	shareTokenOver: vi.fn(async () => over),
	shareGateOpen: (_t: string, scope: { secretHash: string | null }) => !scope.secretHash,
	unlockShare: vi.fn()
}));
vi.mock('$lib/server/storage/kalamapsDb', () => ({
	kmQuery: vi.fn(async () => ({ rowCount: 0, rows: [] })),
	getLayerConfig: vi.fn(async () => [])
}));
vi.mock('$lib/server/security/audit', () => ({ audit: vi.fn() }));
const validateSession = vi.fn();
vi.mock('$lib/server/security/session', () => ({
	SESSION_COOKIE: 'km_session',
	sessionCookieOptions: vi.fn(),
	validateSession: (t: string) => validateSession(t)
}));
const pageState = vi.hoisted(() => ({
	status: 410,
	error: null as { message: string; back?: true } | null,
	params: { token: 't' }
}));
vi.mock('$app/state', () => ({ page: pageState }));
vi.mock(
	'$lib/components/map/MapShell.svelte',
	() => import('../../stubs/MapShellStub.svelte')
);
vi.mock('$lib/utils/viewport/ViewportManager', () => ({
	ViewportManager: class {
		goTo() {}
		fitBounds() {}
		endFollow() {}
		destroy() {}
	}
}));

import { load } from '../../../src/routes/tripshare/[token]/+page.server';
import Page from '../../../src/routes/tripshare/[token]/+page.svelte';
import ErrorPage from '../../../src/routes/tripshare/[token]/+error.svelte';

const scope = (secretHash: string | null) => ({
	deviceId: 1,
	serverId: 's',
	viewFrom: new Date('2026-01-01'),
	viewTo: new Date('2026-01-02'),
	endsAt: null,
	placesUserId: null,
	shows: { name: false, speed: false },
	secretHash
});

/** The share page's load for a visitor with or without the session cookie. */
async function open(cookie: string | undefined) {
	const setHeaders = vi.fn();
	const event = {
		params: { token: 't' },
		request: new Request('https://maps.example.org/tripshare/t'),
		getClientAddress: () => '192.0.2.1',
		cookies: { get: (n: string) => (n === 'km_session' ? cookie : undefined) },
		setHeaders
	};
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const out = await (load as any)(event).then(
		(data: Record<string, unknown>) => ({ data, error: null }),
		(e: { status: number; body: Record<string, unknown> }) => ({ data: null, error: e })
	);
	return { ...out, setHeaders };
}

const PRIVATE = { 'cache-control': 'private, no-store' };

describe('share page: what the load says of a session', () => {
	beforeEach(() => {
		row = scope(null);
		over = false;
		validateSession.mockReset().mockResolvedValue({ id: 7, username: 'someone' });
	});

	it('says yes and nothing about who, in an answer no cache may keep', async () => {
		const { data, setHeaders } = await open('good');
		expect(data.back).toBe(true);
		expect(JSON.stringify(data)).not.toContain('someone');
		expect(setHeaders).toHaveBeenCalledWith(PRIVATE);
	});

	it('gives a guest no key and no header, without asking the database', async () => {
		const { data, setHeaders } = await open(undefined);
		expect(data).not.toHaveProperty('back');
		expect(setHeaders).not.toHaveBeenCalled();
		expect(validateSession).not.toHaveBeenCalled();
	});

	it.each([
		['an ended session', () => validateSession.mockResolvedValue(null)],
		['a failing check', () => validateSession.mockRejectedValue(new Error('down'))]
	])('counts %s as no and serves the page', async (_, arrange) => {
		arrange();
		const { data, setHeaders } = await open('old');
		expect(data.locked).toBe(false);
		expect(data).not.toHaveProperty('back');
		expect(setHeaders).not.toHaveBeenCalled();
	});

	it('says it on the password form too', async () => {
		row = scope('hash');
		expect((await open('good')).data).toEqual({ locked: true, back: true });
		expect((await open(undefined)).data).toEqual({ locked: true });
	});

	it.each([
		[410, true],
		[404, false]
	])('says it on the %s page too', async (status, isOver) => {
		row = null;
		over = isOver;
		const mine = await open('good');
		expect(mine.error).toMatchObject({ status, body: { back: true } });
		expect(mine.setHeaders).toHaveBeenCalledWith(PRIVATE);
		const guest = await open(undefined);
		expect(guest.error.status).toBe(status);
		expect(guest.error.body).not.toHaveProperty('back');
	});
});

const link = () => screen.queryByRole('link', { name: 'Back to KalaMaps' });
/** The link's module is imported on demand: give it the time to arrive. */
const found = () => screen.findByRole('link', { name: 'Back to KalaMaps' }, { timeout: 5000 });
const settle = async () => {
	await import('../../../src/routes/tripshare/[token]/BackLink.svelte');
	await new Promise((r) => setTimeout(r, 0));
};

const viewer = {
	locked: false,
	live: false,
	speed: false,
	endsAt: null,
	name: null,
	viewFrom: '2026-01-01T00:00:00Z',
	viewTo: '2026-01-02T00:00:00Z',
	layerConfig: [],
	places: []
};

describe('share page: the link into the app', () => {
	beforeEach(() => {
		vi.stubGlobal('requestAnimationFrame', () => 0);
		vi.stubGlobal('cancelAnimationFrame', () => {});
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => Response.json({ positions: [], metadata: { detail: 'full' } }))
		);
		vi.stubGlobal(
			'WebSocket',
			class {
				close() {}
			}
		);
	});
	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
	});

	const faces = {
		viewer: (back: boolean) =>
			render(Page, { data: { ...viewer, ...(back && { back }) } as never, form: null }),
		'password form': (back: boolean) =>
			render(Page, { data: { locked: true, ...(back && { back }) } as never, form: null }),
		'error page': (back: boolean) => {
			pageState.error = { message: 'This link is over', ...(back && { back: true as const }) };
			return render(ErrorPage);
		}
	};

	it.each(Object.entries(faces))('is on the %s with a session', async (_, show) => {
		const shown = show(true);
		expect((await found()).getAttribute('href')).toBe('/map');
		shown.unmount();
		expect(link()).toBeNull();
	});

	it.each(Object.entries(faces))('is not on the %s without one', async (_, show) => {
		show(false);
		await settle();
		expect(link()).toBeNull();
	});
});
