import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// The share page load, the unlock action and the track endpoint run for real over a
// stubbed km_share_tokens row; the DB and the track queries are the only stand-ins.
let row: Record<string, unknown> | null = null;
const kmQuery = vi.fn(async (sql: string) =>
	/FROM km_share_tokens/.test(sql) && row
		? { rowCount: 1, rows: [row] }
		: { rowCount: /UPDATE/.test(sql) ? 1 : 0, rows: [] }
);
vi.mock('$lib/server/storage/kalamapsDb', () => ({
	kmQuery: (sql: string) => kmQuery(sql),
	getLayerConfig: vi.fn(async () => ({ levels: [] })),
	queryLodTrack: vi.fn(async () => ({ positions: [], level: 0, detail: 'x' })),
	queryLiveTail: vi.fn(async () => []),
	queryTripStats: vi.fn(async () => ({ distanceKm: 1, maxKmh: 1 })),
	projectTraccarTail: vi.fn(() => []),
	prefillDevice: vi.fn(() => []),
	reachesLiveEdge: vi.fn(() => false)
}));
const relay = vi.hoisted(() => vi.fn());
vi.mock('$lib/shared/relayDb', () => ({ resolveShareRelay: relay }));
const audit = vi.fn();
vi.mock('$lib/server/security/audit', () => ({ audit: (...a: unknown[]) => audit(...a) }));

import { load, actions } from '../../../src/routes/tripshare/[token]/+page.server';
import { GET } from '../../../src/routes/tripshare/[token]/track/+server';
import { _resetForTests } from '../../../src/lib/server/security/rateLimiter';
import { hashPassword } from '../../../src/lib/server/security/password';
import { shareUnlockCookieName, shareUnlockValue } from '../../../src/lib/shared/shareUnlock';

// Real scrypt at N=2^17 (about 0.3 s each, more under a loaded full run): do not rely on the 5 s default.
vi.setConfig({ testTimeout: 20_000 });

const TOKEN = 'tok-123';
const NAME = shareUnlockCookieName(TOKEN);

function cookies(init: Record<string, string> = {}) {
	const jar = { ...init };
	return {
		jar,
		get: (n: string) => jar[n],
		getAll: () => Object.entries(jar).map(([name, value]) => ({ name, value })),
		set: vi.fn((n: string, v: string, _o?: Record<string, unknown>) => (jar[n] = v))
	};
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const call = (fn: any, ev: Record<string, unknown>) => fn(ev);
const baseRow = (secret_hash: string | null) => ({
	device_id: '4',
	server_id: 's',
	view_from: new Date('2026-01-01'),
	view_to: new Date('2026-01-02'),
	secret_hash
});
const loadEv = (c: ReturnType<typeof cookies>) => ({
	params: { token: TOKEN },
	request: new Request('https://x/'),
	getClientAddress: () => '1.2.3.4',
	cookies: c
});
const trackEv = (c: ReturnType<typeof cookies>) => ({
	params: { token: TOKEN },
	url: new URL('https://x/tripshare/t/track'),
	cookies: c
});
const form = (secret: string) => {
	const fd = new FormData();
	fd.set('secret', secret);
	return new Request('https://x/', { method: 'POST', body: fd });
};
const statusOf = async (p: Promise<unknown>) =>
	p.then(
		(r) => (r as Response).status ?? 200,
		(e) => e.status
	);

beforeEach(() => relay.mockResolvedValue({ serverId: 's' }));

// No connection row and a disabled one both resolve to no relay (relayDb.test).
describe('a link whose connection is gone or disabled', () => {
	it.each([
		['a finished drive', new Date('2026-01-02')],
		['a live link', null]
	])('opens %s, page and track', async (_, view_to) => {
		relay.mockResolvedValue(null);
		row = { ...baseRow(null), view_to };
		expect((await call(load, loadEv(cookies()))).locked).toBe(false);
		expect(await statusOf(call(GET, trackEv(cookies())))).toBe(200);
	});
});

describe('share link with a secret', () => {
	let hash: string;
	beforeEach(async () => {
		hash = await hashPassword('s3cret');
		row = baseRow(hash);
		audit.mockClear();
	});

	it('page load serves nothing of the share until unlocked', async () => {
		const out = await call(load, loadEv(cookies()));
		expect(out).toEqual({ locked: true });
		expect(audit).not.toHaveBeenCalled();
	});

	it('page load opens with the valid cookie', async () => {
		const out = await call(load, loadEv(cookies({ [NAME]: shareUnlockValue(TOKEN, hash) })));
		expect(out.locked).toBe(false);
		expect(out.viewFrom).toBeDefined();
	});

	it('page load stays locked with another link\'s or a stale cookie', async () => {
		const stale = shareUnlockValue(TOKEN, 'old-hash');
		expect((await call(load, loadEv(cookies({ [NAME]: stale })))).locked).toBe(true);
	});

	it('track is 403 without the cookie and served with it', async () => {
		expect(await statusOf(call(GET, trackEv(cookies())))).toBe(403);
		const ok = cookies({ [NAME]: shareUnlockValue(TOKEN, hash) });
		expect(await statusOf(call(GET, trackEv(ok)))).toBe(200);
	});

	it('track is 403 after the secret changed', async () => {
		const c = cookies({ [NAME]: shareUnlockValue(TOKEN, hash) });
		row = baseRow(await hashPassword('new'));
		expect(await statusOf(call(GET, trackEv(c)))).toBe(403);
	});

	it('a wrong secret returns an error and sets no cookie', async () => {
		const c = cookies();
		const r = await call(actions.unlock, {
			params: { token: TOKEN },
			request: form('nope'),
			cookies: c
		});
		expect(r.status).toBe(403);
		expect(r.data.unlockError).toBe('Wrong password.');
		expect(c.set).not.toHaveBeenCalled();
		expect(JSON.stringify(audit.mock.calls)).not.toContain('nope');
	});

	it('a parallel burst of wrong secrets is cut off before the scrypt queue', async () => {
		_resetForTests();
		const results = await Promise.all(
			Array.from({ length: 30 }, (_, i) =>
				call(actions.unlock, {
					params: { token: TOKEN },
					request: form(`guess-${i}`),
					cookies: cookies()
				})
			)
		);
		const statuses = results.map((r) => r.status);
		expect(statuses.filter((s) => s === 403)).toHaveLength(5); // free guesses per link
		expect(statuses.filter((s) => s === 429)).toHaveLength(25);
	}, 30_000);

	it('a right secret clears the link back-off, so a typo after it is not punished', async () => {
		_resetForTests();
		const unlock = (secret: string) =>
			call(actions.unlock, { params: { token: TOKEN }, request: form(secret), cookies: cookies() }).catch(
				(e: { status: number }) => e
			);
		for (let i = 0; i < 4; i++) expect((await unlock('nope')).status).toBe(403);
		expect((await unlock('s3cret')).status).toBe(303);
		// four more wrong ones: without the clear the link would be blocked from the 1st
		for (let i = 0; i < 4; i++) expect((await unlock('nope')).status).toBe(403);
	}, 30_000);

	it('an empty secret is refused', async () => {
		const r = await call(actions.unlock, {
			params: { token: TOKEN },
			request: form(''),
			cookies: cookies()
		});
		expect(r.status).toBe(400);
	});

	it('the right secret sets an HttpOnly Lax cookie on Path=/ that then opens the link', async () => {
		const c = cookies();
		const res = await call(actions.unlock, {
			params: { token: TOKEN },
			request: form('s3cret'),
			cookies: c
		}).catch((e: { status: number }) => e);
		expect(res.status).toBe(303);
		const [name, value, opts] = c.set.mock.calls[0];
		expect(name).toBe(NAME);
		expect(opts).toMatchObject({ path: '/', httpOnly: true, sameSite: 'lax' });
		expect((await call(load, loadEv(cookies({ [name]: value })))).locked).toBe(false);
	});
});

describe('share.visit audit', () => {
	afterEach(() => vi.unstubAllEnvs());

	it('records the client behind a trusted proxy, not the proxy', async () => {
		vi.stubEnv('KM_TRUSTED_PROXIES', '10.0.0.5');
		row = baseRow(null);
		audit.mockClear();
		await call(load, {
			params: { token: TOKEN },
			request: new Request('https://x/', { headers: { 'x-forwarded-for': '203.0.113.7' } }),
			getClientAddress: () => '::ffff:10.0.0.5',
			cookies: cookies()
		});
		const visit = audit.mock.calls.find((c) => c[1] === 'share.visit');
		expect(visit?.[3]).toMatchObject({ ip: '203.0.113.7' });
	});

	it('records a direct visitor in normalised form, and blank when there is no address', async () => {
		row = baseRow(null);
		audit.mockClear();
		const direct = (getClientAddress: () => string) =>
			call(load, {
				params: { token: TOKEN },
				request: new Request('https://x/'),
				getClientAddress,
				cookies: cookies()
			});
		await direct(() => '::ffff:192.168.1.5');
		await direct(() => {
			throw new Error('no address');
		});
		const ips = audit.mock.calls.filter((c) => c[1] === 'share.visit').map((c) => c[3].ip);
		expect(ips).toEqual(['192.168.1.5', '']);
	});

	it('counts no visit when the open page reads a changed link anew', async () => {
		row = baseRow(null);
		audit.mockClear();
		kmQuery.mockClear();
		await call(load, { ...loadEv(cookies()), isDataRequest: true });
		expect(audit).not.toHaveBeenCalled();
		expect(kmQuery.mock.calls.some(([sql]) => /visit_count/.test(sql))).toBe(false);
	});
});

describe('share link without a secret', () => {
	it('behaves as before: no cookie needed', async () => {
		row = baseRow(null);
		expect((await call(load, loadEv(cookies()))).locked).toBe(false);
		expect(await statusOf(call(GET, trackEv(cookies())))).toBe(200);
	});

	it('an unknown link is still a 404', async () => {
		row = null;
		expect(await statusOf(call(GET, trackEv(cookies())))).toBe(404);
	});
});
