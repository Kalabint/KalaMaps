import { beforeEach, describe, expect, it, vi } from 'vitest';

// The page and track lines of the table in docs/design/sharing.md: the real load,
// endpoint and link lookup over a stubbed database. Invented positions.
const T0 = Date.parse('2025-03-01T10:00:00Z');
/** Fixes 10 s and about 111 m apart, going north, at 40 km/h. */
const fixes = Array.from({ length: 41 }, (_, i) => ({
	ts: T0 + i * 10_000,
	lat: 10 + i * 0.001,
	lng: 20,
	speed: 40
}));

const m = vi.hoisted(() => ({ places: vi.fn(), ahead: vi.fn() }));
let row: Record<string, unknown> | null;
let known: boolean;
let sql: string[];

/** The device stood at its start before the window and stands at its end after it. */
const stood = [{ ...fixes[0], ts: T0 - 60_000 }, ...fixes, { ...fixes[40], ts: T0 + 460_000 }];

const kmQuery = vi.fn(async (text: string, params: unknown[] = []) => {
	sql.push(text);
	const one = (r: object | null) => ({ rowCount: r ? 1 : 0, rows: r ? [r] : [] });
	if (/SELECT 1 FROM km_share_tokens/.test(text)) return one(known ? {} : null);
	if (/FROM km_share_tokens t/.test(text)) return one(row);
	if (/FROM km_devices/.test(text)) return one({ name: 'Blue van' });
	if (/FROM km_places/.test(text)) return one({ lat: 10.5, lon: 20, radiusM: 100 });
	if (/FROM km_pruned/.test(text)) return { rowCount: 0, rows: fakeShareRows(stood, text, params) };
	return { rowCount: 1, rows: [] };
});
vi.mock('$lib/server/storage/kalamapsDb', () => ({
	kmQuery: (text: string, params?: unknown[]) => kmQuery(text, params),
	getLayerConfig: vi.fn(async () => ({ levels: [] })),
	queryLodTrack: vi.fn(async (_s, _d, from: Date, to: Date) => ({
		positions: fixes
			.filter((p) => p.ts >= +from && p.ts <= +to)
			.map((p) => ({ ...p, course: 0, alt: 500 })),
		level: 0,
		detail: 'x'
	})),
	queryLiveTail: vi.fn(async () => []),
	queryTripStats: vi.fn(async () => ({ distanceKm: 4, maxKmh: 40 })),
	projectTraccarTail: vi.fn(() => []),
	prefillDevice: vi.fn(() => []),
	reachesLiveEdge: vi.fn(() => false)
}));
vi.mock('$lib/shared/relayDb', () => ({
	resolveShareRelay: vi.fn(async () => ({ serverId: 's' })),
	isPushDevice: vi.fn(async () => false)
}));
vi.mock('$lib/server/security/audit', () => ({ audit: vi.fn() }));
vi.mock('$lib/server/storage/places', () => ({ sharedPlaces: () => m.places() }));
vi.mock('$lib/server/shareAhead', () => ({ aheadTo: () => m.ahead() }));

import { fakeShareRows } from '../../lib/shared/fakeShareDb';
import { queryLiveTail } from '$lib/server/storage/kalamapsDb';
import { load } from '../../../src/routes/tripshare/[token]/+page.server';
import { GET } from '../../../src/routes/tripshare/[token]/track/+server';
import { _resetShareWindows } from '../../../src/lib/server/shareView';
import { _resetForTests } from '../../../src/lib/server/security/rateLimiter';

const cookies = { get: () => undefined, set: () => {} };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const page = (): any =>
	load({
		params: { token: 'tok' },
		request: new Request('https://x/'),
		getClientAddress: () => '1.2.3.4',
		cookies
	} as never);
const track = async (query = 'zoom=4') => {
	const res = await GET({
		params: { token: 'tok' },
		url: new URL(`https://x/tripshare/tok/track?${query}`),
		cookies,
		getClientAddress: () => '1.2.3.4',
		request: new Request('https://x/')
	} as never);
	const text = await res.text();
	return { text, body: JSON.parse(text) };
};

const link = (shows: object | null, over: object = {}) => ({
	device_id: '4',
	server_id: 's',
	view_from: new Date(T0),
	view_to: new Date(T0 + 400_000),
	secret_hash: null,
	places_user_id: null,
	created_by: '2',
	shows,
	ends_at: null,
	...over
});
const EVERYTHING = { name: true, speed: true, ends: true, to: 7 };
const NOTHING = { name: false, speed: false, ends: false, to: null };

beforeEach(() => {
	_resetForTests();
	_resetShareWindows();
	sql = [];
	known = true;
	row = link(NOTHING);
	m.places.mockReset().mockResolvedValue([]);
	m.ahead.mockReset().mockResolvedValue({
		arrivesAt: T0 + 900_000,
		line: [
			[20, 10.4],
			[20, 10.5]
		],
		at: { ts: T0 + 400_000, lat: 10.4, lng: 20 }
	});
});

describe('page and track of a link', () => {
	it('an unknown link is a 404, one that is over a 410', async () => {
		row = null;
		known = false;
		await expect(page()).rejects.toMatchObject({ status: 404 });
		await expect(track()).rejects.toMatchObject({ status: 404 });
		known = true;
		await expect(page()).rejects.toMatchObject({ status: 410 });
		await expect(track()).rejects.toMatchObject({ status: 410 });
	});

	it('looks a link up only while its maker holds the device', async () => {
		await page();
		const lookup = sql.find((s) => /FROM km_share_tokens t/.test(s))!;
		expect(lookup).toContain('revoked_at IS NULL');
		expect(lookup).toContain('km_device_access');
		expect(lookup).toContain('NOT u.disabled');
	});

	it('a locked link answers the form and nothing of the share', async () => {
		row = link(EVERYTHING, { secret_hash: 'scrypt:x', places_user_id: '2' });
		expect(await page()).toEqual({ locked: true });
		await expect(track()).rejects.toMatchObject({ status: 403 });
		expect(m.places).not.toHaveBeenCalled();
	});

	it('gives the name only when it is on', async () => {
		expect((await page()).name).toBeNull();
		expect(sql.some((s) => /FROM km_devices/.test(s))).toBe(false);
		row = link(EVERYTHING);
		expect((await page()).name).toBe('Blue van');
	});

	it('the track never carries a name, a device or an id', async () => {
		row = link(EVERYTHING);
		expect((await track()).text).not.toMatch(/Blue van|device|serverId|"id"/i);
	});

	it('speed off: no speed anywhere in the track', async () => {
		const { text, body } = await track();
		expect(body.positions.length).toBeGreaterThan(0);
		expect(text).not.toContain('"speed"');
		expect(body.metadata.maxKmh).toBeNull();
	});

	it('speed on: speed and top speed', async () => {
		row = link(EVERYTHING);
		const { body } = await track();
		expect(body.positions[0].speed).toBe(40);
		expect(body.metadata.maxKmh).toBe(40);
	});

	it('tells a guest of a link with hidden ends no instant of the stored window', async () => {
		row = link({ ...EVERYTHING, ends: false }, { places_user_id: '2' });
		const data = await page();
		const given = JSON.stringify(data) + (await track()).text + (await track('zoom=14')).text;
		for (const t of [T0, T0 + 400_000]) {
			expect(given).not.toContain(new Date(t).toISOString());
			expect(given).not.toContain(String(t));
		}
		// The page gets the visible window.
		expect(Date.parse(data.viewFrom)).toBeGreaterThan(T0);
		expect(Date.parse(data.viewTo)).toBeLessThan(T0 + 400_000);
	});

	it('tells the present while a live link with a hidden start shows nothing', async () => {
		// The car has not left: the stored start is when it was shared, or departed.
		row = link(NOTHING, { view_from: new Date(T0 + 400_000), view_to: null });
		const before = Date.now();
		const data = await page();
		expect(Date.parse(data.viewFrom)).toBeGreaterThanOrEqual(before);
		expect(data.viewTo).toBeNull();
		expect(JSON.stringify(data)).not.toContain(new Date(T0 + 400_000).toISOString());
	});

	it('start and end off: nothing within 300 m of either, whatever is asked for', async () => {
		const { body } = await track(
			`zoom=14&from=${new Date(T0).toISOString()}&to=${new Date(T0 + 400_000).toISOString()}`
		);
		const lats = body.positions.map((p: { lat: number }) => p.lat);
		expect(Math.min(...lats)).toBeGreaterThanOrEqual(10.0027);
		expect(Math.max(...lats)).toBeLessThanOrEqual(10.0373);
	});

	it('leaves out a place that holds a hidden position', async () => {
		row = link(NOTHING, { places_user_id: '2' });
		m.places.mockResolvedValue([
			{ id: 1, name: 'Home', lat: 10, lon: 20, radiusM: 100 },
			{ id: 2, name: 'Depot', lat: 10.02, lon: 20, radiusM: 100 }
		]);
		expect((await page()).places.map((p: { name: string }) => p.name)).toEqual(['Depot']);
	});

	it('reads no places for a link without them', async () => {
		expect((await page()).places).toEqual([]);
		expect(m.places).not.toHaveBeenCalled();
	});

	it('gives the way ahead only to a live link that shows it, when asked', async () => {
		row = link(EVERYTHING, { view_to: null });
		expect((await track('ahead=1&zoom=20')).body.ahead.arrivesAt).toBe(T0 + 900_000);
		expect((await track()).body.ahead).toBeUndefined();
		row = link(EVERYTHING);
		expect((await track('ahead=1&zoom=20')).body.ahead).toBeUndefined();
		row = link(NOTHING, { view_to: null });
		expect((await track('ahead=1&zoom=20')).body.ahead).toBeUndefined();
		expect(m.ahead).toHaveBeenCalledTimes(1);
	});

	it('fills a finished window past the archive from the raw fixes, not beyond its end', async () => {
		row = link(EVERYTHING);
		await track();
		expect(vi.mocked(queryLiveTail).mock.lastCall?.[3]).toEqual(new Date(T0 + 400_000));
		vi.mocked(queryLiveTail).mockClear();
		await track(`zoom=14&from=${new Date(T0).toISOString()}&to=${new Date(T0 + 100_000).toISOString()}`);
		expect(queryLiveTail).not.toHaveBeenCalled();
	});

	it('says when a live link ends', async () => {
		const end = new Date(Date.now() + 3_600_000);
		row = link(NOTHING, { view_to: end, ends_at: end });
		expect(await page()).toMatchObject({ live: true, endsAt: end.getTime(), speed: false });
	});
});
