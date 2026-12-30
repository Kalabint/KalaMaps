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
	shows: { name: true, speed: false, places: true, to: null },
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

	const madeOf = async (last?: boolean) => {
		const shows = { name: false, speed: true, places: false, to: null, last };
		await post(live({ shows }));
		return m.create.mock.calls.at(-1)![0];
	};

	it('starts a link from now at this moment, however old the newest position', async () => {
		const ts = Date.now() - 72 * HOUR;
		m.lastFix.mockResolvedValue({ ts, lat: 1, lon: 2 });
		const before = Date.now();
		for (const on of [true, false]) {
			expect((await startOf({ shows: { last: on } })) - before).toBeGreaterThanOrEqual(0);
		}
		expect((await madeOf(true)).shows.last).toEqual({ ts, lat: 1, lng: 2 });
		expect((await madeOf(false)).shows).not.toHaveProperty('last');
		expect((await madeOf()).shows).not.toHaveProperty('last');
	});

	it('keeps what Traccar holds beyond the database as the last position', async () => {
		const newer = Date.now() - 60_000;
		m.lastFix.mockResolvedValue({ ts: newer - HOUR, lat: 1, lon: 2 });
		m.relay.mockResolvedValue({ serverId: 's' });
		m.upstream.mockResolvedValue([
			{ fixTime: new Date(newer).toISOString(), latitude: 3, longitude: 4 },
			{ fixTime: new Date(newer + 1).toISOString(), latitude: 0, longitude: 0 }
		]);
		expect((await madeOf(true)).shows.last).toEqual({ ts: newer, lat: 3, lng: 4 });
	});

	it('keeps none without a position, nor for a running drive or a finished one', async () => {
		expect((await madeOf(true)).shows).not.toHaveProperty('last');
		m.lastFix.mockResolvedValue({ ts: Date.now() - HOUR, lat: 1, lon: 2 });
		m.drives.mockResolvedValue([{ startedAt: Date.now() - HOUR, endedAt: Date.now() }]);
		const shows = { name: false, speed: true, places: false, to: null, last: true };
		for (const window of [
			{ kind: 'live', start: 'drive', until: null },
			{ kind: 'drive', from: 1000, to: 2000, keep: null }
		]) {
			await post(live({ window, shows }));
			expect(m.create.mock.calls.at(-1)![0].shows).not.toHaveProperty('last');
		}
	});

	it('makes a link for a granted device, in the maker’s name', async () => {
		const res = await post(live());
		expect(await res.json()).toMatchObject({ url: '/tripshare/tok' });
		expect(m.create.mock.calls[0][0]).toMatchObject({
			deviceId: 3,
			serverId: 's',
			createdBy: 5,
			placesUserId: 5,
			shows: { name: true, speed: false, to: null }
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
			post(live({ shows: { name: false, speed: true, places: false, to: 9 } }))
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
