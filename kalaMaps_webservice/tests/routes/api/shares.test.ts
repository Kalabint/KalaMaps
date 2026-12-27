import { beforeEach, describe, expect, it, vi } from 'vitest';

// The app's share endpoint over a stubbed database: who may make and end what.
const m = vi.hoisted(() => ({
	query: vi.fn(),
	drives: vi.fn(),
	create: vi.fn(),
	end: vi.fn(),
	list: vi.fn(),
	lastFix: vi.fn(),
	relay: vi.fn(),
	upstream: vi.fn()
}));
vi.mock('$lib/server/storage/lastFix', () => ({ queryLastFix: m.lastFix }));
vi.mock('$lib/shared/relayDb', () => ({
	resolveShareRelay: m.relay,
	fetchTraccarWindow: m.upstream
}));
vi.mock('$lib/server/storage/kalamapsDb', () => ({ kmQuery: m.query }));
vi.mock('$lib/server/storage/drives', () => ({ queryDrives: m.drives }));
vi.mock('$lib/server/storage/pulse', () => ({ TRIP_GAP_S: 900 }));
vi.mock('$lib/server/devices', () => ({ getAllDeviceRefs: vi.fn(), getUserDeviceRefs: vi.fn() }));
vi.mock('$lib/server/security/audit', () => ({ audit: vi.fn() }));
vi.mock('$lib/server/security/shareToken', () => ({
	createShareToken: m.create,
	endOwnShare: m.end,
	listOwnShares: m.list,
	shareBase: () => process.env.PUBLIC_SHARE_BASE ?? ''
}));

import { GET, POST } from '../../../src/routes/(protected)/api/shares/+server';
import { ENDPOINTS } from '../../../src/lib/server/api/catalog';
import { DELETE } from '../../../src/routes/(protected)/api/shares/[id]/+server';

const user = { id: 5, username: 'u', isAdmin: false };
const HOUR = 3_600_000;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const post = (body: unknown): any =>
	POST({
		locals: { user },
		url: new URL('https://maps.example.org/api/shares'),
		request: new Request('https://maps.example.org/api/shares', {
			method: 'POST',
			body: JSON.stringify(body)
		})
	} as never);

const live = (over: object = {}) => ({
	serverId: 's',
	deviceId: 3,
	window: { kind: 'live', start: 'now', until: Date.now() + HOUR },
	shows: { name: true, speed: false, places: true, ends: true, to: null },
	password: null,
	...over
});

/** The grant query answers with a row for device 3 only. */
beforeEach(() => {
	vi.clearAllMocks();
	m.query.mockImplementation(async (sql: string, params: unknown[]) => ({
		rowCount: /km_device_access/.test(sql) && params[2] === 3 ? 1 : 0,
		rows: []
	}));
	m.create.mockResolvedValue({ token: 'tok', expiresAt: null });
	m.drives.mockResolvedValue([]);
	m.lastFix.mockResolvedValue(null);
	m.relay.mockResolvedValue(null);
	m.upstream.mockResolvedValue([]);
});

describe('POST /api/shares', () => {
	it('names the public host in the link when one is set', async () => {
		vi.stubEnv('PUBLIC_SHARE_BASE', 'https://maps.example.org');
		const res = await post(live());
		expect(await res.json()).toMatchObject({ url: 'https://maps.example.org/tripshare/tok' });
		vi.unstubAllEnvs();
	});

	const startOf = async (over: object = {}) => {
		await post(live(over));
		return (m.create.mock.calls.at(-1)![0].viewFrom as Date).getTime();
	};

	it('starts a link from now at the position the device has, however old', async () => {
		const ts = Date.now() - 72 * HOUR;
		m.lastFix.mockResolvedValue({ ts });
		expect(await startOf()).toBe(ts - 1);
	});

	it('takes what Traccar holds beyond the database as that position', async () => {
		const newer = Date.now() - 60_000;
		m.lastFix.mockResolvedValue({ ts: newer - HOUR });
		m.relay.mockResolvedValue({ serverId: 's' });
		m.upstream.mockResolvedValue([{ fixTime: new Date(newer).toISOString() }]);
		expect(await startOf()).toBe(newer - 1);
	});

	it('starts at the present with no position, or with the start hidden', async () => {
		const before = Date.now();
		expect(await startOf()).toBeGreaterThanOrEqual(before);
		m.lastFix.mockResolvedValue({ ts: before - HOUR });
		const shows = { name: true, speed: false, places: false, ends: false, to: null };
		expect(await startOf({ shows })).toBeGreaterThanOrEqual(before);
	});

	it('makes a link for a granted device, in the maker’s name', async () => {
		const res = await post(live());
		expect(await res.json()).toMatchObject({ url: '/tripshare/tok' });
		expect(m.create.mock.calls[0][0]).toMatchObject({
			deviceId: 3,
			serverId: 's',
			createdBy: 5,
			placesUserId: 5,
			shows: { name: true, speed: false, ends: true, to: null }
		});
		const { viewTo, expiresAt } = m.create.mock.calls[0][0];
		expect(viewTo).toEqual(expiresAt);
	});

	it('refuses a device the user does not hold', async () => {
		await expect(post(live({ deviceId: 4 }))).rejects.toMatchObject({ status: 403 });
		expect(m.create).not.toHaveBeenCalled();
	});

	it('refuses an end in the past and a place of somebody else', async () => {
		const past = { kind: 'live', start: 'now', until: Date.now() - 1000 };
		await expect(post(live({ window: past }))).rejects.toMatchObject({ status: 400 });
		await expect(
			post(live({ shows: { name: false, speed: true, places: false, ends: true, to: 9 } }))
		).rejects.toMatchObject({ status: 400 });
		expect(m.create).not.toHaveBeenCalled();
	});

	it('starts at the running drive, and refuses when none runs', async () => {
		const window = { kind: 'live', start: 'drive', until: null };
		await expect(post(live({ window }))).rejects.toMatchObject({ status: 400 });
		const startedAt = Date.now() - HOUR;
		m.drives.mockResolvedValue([{ startedAt, endedAt: Date.now() - 1000 }]);
		await post(live({ window }));
		expect(m.create.mock.calls[0][0]).toMatchObject({
			viewFrom: new Date(startedAt),
			viewTo: null,
			expiresAt: null
		});
	});

	it('gives a drive its own window and the chosen lifetime', async () => {
		const window = { kind: 'drive', from: 1000, to: 2000, keep: 'week' };
		await post(live({ window }));
		const made = m.create.mock.calls[0][0];
		expect([made.viewFrom.getTime(), made.viewTo.getTime()]).toEqual([1000, 2000]);
		expect(made.expiresAt.getTime() - Date.now()).toBeGreaterThan(6 * 24 * HOUR);
		// no way ahead on a drive
		expect(made.shows.to).toBeNull();
	});
});

describe('a drive with its ends hidden', () => {
	const window = { kind: 'drive', from: 1000, to: 2000, keep: 'week' };
	const hidden = { name: false, speed: true, places: false, ends: false, to: null };

	it('is refused when the link would show nothing', async () => {
		await expect(post(live({ window, shows: hidden }))).rejects.toMatchObject({
			status: 422,
			body: { message: expect.stringContaining('Show start and end') }
		});
		expect(m.create).not.toHaveBeenCalled();
	});

	it('leaves a live link with a hidden start as it is', async () => {
		await post(live({ shows: hidden }));
		expect(m.create).toHaveBeenCalled();
	});
});

describe('DELETE /api/shares/{id}', () => {
	const del = () => DELETE({ locals: { user }, params: { id: 'abc' } } as never);

	it('ends only the caller’s own link', async () => {
		m.end.mockResolvedValue('ended');
		expect((await del()).status).toBe(200);
		expect(m.end).toHaveBeenCalledWith(5, 'abc');
		m.end.mockResolvedValue(null);
		await expect(del()).rejects.toMatchObject({ status: 404 });
	});
});

describe('GET /api/shares', () => {
	it('lists the caller’s own links, of one device when asked', async () => {
		m.list.mockResolvedValue([
			{ id: 'a', serverId: 's', deviceId: 3 },
			{ id: 'b', serverId: 's', deviceId: 8 }
		]);
		const get = (q: string) =>
			GET({ locals: { user }, url: new URL(`https://x/api/shares${q}`) } as never);
		expect((await (await get('')).json()).shares).toHaveLength(2);
		expect(m.list).toHaveBeenCalledWith(5, '');
		const one = await (await get('?device=s:3')).json();
		expect(one.shares.map((s: { id: string }) => s.id)).toEqual(['a']);
		expect(one.driveStart).toBeNull();
		await expect(get('?device=s:4')).rejects.toMatchObject({ status: 403 });
	});
});

describe('access keys', () => {
	it('reach no share endpoint', () => {
		expect(ENDPOINTS.some((e) => e.route.includes('/api/shares'))).toBe(false);
	});
});
