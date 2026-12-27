import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
	validate: vi.fn(),
	relay: vi.fn(),
	pushed: vi.fn(),
	over: vi.fn(),
	query: vi.fn(),
	lod: vi.fn(),
	tail: vi.fn(),
	stats: vi.fn(),
	prefill: vi.fn(),
	lastFix: vi.fn(),
	passes: vi.fn()
}));
vi.mock('$lib/server/storage/lastFix', () => ({ queryLastFix: m.lastFix }));
vi.mock('$lib/server/storage/passes', () => ({ queryPassTracks: m.passes }));

vi.mock('$lib/server/security/shareToken', () => ({
	validateShareToken: m.validate,
	shareTokenOver: m.over,
	shareGateOpen: () => true
}));
vi.mock('$lib/shared/relayDb', () => ({
	resolveShareRelay: m.relay,
	isPushDevice: m.pushed
}));
vi.mock('$lib/server/storage/kalamapsDb', () => ({
	kmQuery: m.query,
	queryLodTrack: m.lod,
	queryLiveTail: m.tail,
	queryTripStats: m.stats,
	projectTraccarTail: () => [],
	prefillDevice: m.prefill,
	reachesLiveEdge: () => false
}));

import { GET } from '../../../src/routes/tripshare/[token]/track/+server';
import { fakeShareRows } from '../../lib/shared/fakeShareDb';
import { areaOf, inCircles } from '../../../src/lib/shared/shareRules';
import { _resetShareWindows } from '../../../src/lib/server/shareView';
import { _resetForTests } from '../../../src/lib/server/security/rateLimiter';
import { FIT_ZOOM } from '../../../src/lib/utils/tripReplayApi';

const FROM = new Date('2026-01-01T00:00:00Z');
const TO = new Date('2026-01-02T00:00:00Z');
/** What a link made without switches shows. */
const ALL = { name: false, speed: true, ends: true, to: null };

function event(query: string, opts: { peer?: string; socket?: EventEmitter } = {}) {
	return {
		params: { token: 'tok' },
		cookies: { get: () => undefined },
		url: new URL(`https://maps.example.org/tripshare/tok/track?${query}`),
		request: new Request('https://maps.example.org/tripshare/tok/track'),
		getClientAddress: () => opts.peer ?? '192.168.1.5',
		platform: opts.socket ? { req: { socket: opts.socket } } : undefined
	} as never;
}

beforeEach(() => {
	_resetForTests();
	Object.values(m).forEach((f) => f.mockReset());
	m.validate.mockResolvedValue({
		deviceId: 7,
		serverId: 'alpha',
		viewFrom: FROM,
		viewTo: TO,
		shows: ALL
	});
	m.relay.mockResolvedValue({ serverId: 'alpha' });
	m.lod.mockResolvedValue({ positions: [], level: 12, detail: '4096m' });
	m.tail.mockResolvedValue([]);
	m.stats.mockResolvedValue({ distanceKm: 12.5, maxKmh: 124 });
});

const zoomPassed = () => m.lod.mock.calls[0][4] as number;

describe('GET /tripshare/[token]/track', () => {
	it('shows a parked car its one fix, and nothing older than the window', async () => {
		const from = Date.now() - 48 * 3_600_000;
		const scope = {
			deviceId: 7,
			serverId: 'alpha',
			viewFrom: new Date(from),
			viewTo: null,
			shows: ALL
		};
		m.validate.mockResolvedValue(scope);
		const fix = { ts: from + 1, lat: 1, lon: 2, speedKmh: 0, courseDeg: null, altitudeM: null };
		m.lastFix.mockResolvedValue(fix);
		m.lod.mockImplementation(async () => ({ positions: [], level: 12, detail: '4096m' }));
		let { positions } = await (await GET(event('zoom=4'))).json();
		expect(positions).toEqual([{ ts: from + 1, lat: 1, lng: 2, speed: 0, course: 0, alt: 0 }]);
		m.lastFix.mockResolvedValue({ ...fix, ts: from - 1000 });
		({ positions } = await (await GET(event('zoom=4'))).json());
		expect(positions).toEqual([]);
	});

	it('a bbox request skips the window totals and keeps its zoom', async () => {
		for (const zoom of [4, 15]) {
			m.lod.mockClear();
			const res = await GET(event(`bbox=8.4,46.9,8.5,47.0&zoom=${zoom}`));
			expect(zoomPassed()).toBe(zoom);
			const { metadata } = await res.json();
			expect(metadata.distanceKm).toBeNull();
			expect(metadata.maxKmh).toBeNull();
		}
		expect(m.stats).not.toHaveBeenCalled();
	});

	it('an overview (no bbox, zoom <= 6) is answered at FIT_ZOOM with the window totals', async () => {
		for (const query of ['zoom=4', 'zoom=6', '']) {
			m.lod.mockClear();
			m.stats.mockClear();
			const res = await GET(event(query));
			expect(zoomPassed()).toBe(FIT_ZOOM);
			expect(m.stats).toHaveBeenCalledTimes(1);
			expect(m.stats.mock.calls[0].slice(2, 4)).toEqual([FROM, TO]);
			const { metadata } = await res.json();
			expect(metadata.distanceKm).toBe(12.5);
			expect(metadata.maxKmh).toBe(124);
		}
	});

	it('a finer request without bbox keeps its zoom and skips the totals', async () => {
		for (const zoom of [7, 14]) {
			m.lod.mockClear();
			const res = await GET(event(`zoom=${zoom}`));
			expect(zoomPassed()).toBe(zoom);
			const { metadata } = await res.json();
			expect(metadata.distanceKm).toBeNull();
			expect(metadata.maxKmh).toBeNull();
		}
		expect(m.stats).not.toHaveBeenCalled();
	});

	it('serves the track with null totals when the totals query fails', async () => {
		m.stats.mockRejectedValue(new Error('timeout'));
		const res = await GET(event('zoom=4'));
		expect(res.status).toBe(200);
		const { metadata } = await res.json();
		expect(metadata.distanceKm).toBeNull();
		expect(metadata.maxKmh).toBeNull();
	});

	it('a whole-world bbox resolves to a coarse tier, not the finest', async () => {
		await GET(event('bbox=-180,-85,180,85&zoom=22'));
		expect(zoomPassed()).toBeLessThanOrEqual(6);
	});

	it('clamps zoom to [0, 24]', async () => {
		await GET(event('zoom=99'));
		expect(zoomPassed()).toBe(24);
		m.lod.mockClear();
		// clamped to 0, which makes it an overview
		await GET(event('zoom=-5'));
		expect(zoomPassed()).toBe(FIT_ZOOM);
	});

	it('cancels the statement when the client connection closes', async () => {
		const socket = new EventEmitter();
		let signal: AbortSignal | undefined;
		m.lod.mockImplementation(async (...args: unknown[]) => {
			signal = args[6] as AbortSignal;
			socket.emit('close');
			throw new DOMException('Aborted', 'AbortError');
		});
		const res = await GET(event('zoom=4', { socket }));
		expect(signal?.aborted).toBe(true);
		expect(res.status).toBe(499);
		expect(socket.listenerCount('close')).toBe(0);
	});

	it('answers 429 with Retry-After after 300 requests a minute from one address', async () => {
		for (let i = 0; i < 300; i++) {
			expect((await GET(event('zoom=4'))).status).toBe(200);
		}
		const res = await GET(event('zoom=4'));
		expect(res.status).toBe(429);
		expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
		// another address is unaffected
		expect((await GET(event('zoom=4', { peer: '192.168.1.6' }))).status).toBe(200);
	});

	it('still 404s an unknown token', async () => {
		m.validate.mockResolvedValue(null);
		await expect(GET(event('zoom=4'))).rejects.toMatchObject({ status: 404 });
	});
});

describe('a link without a Traccar connection', () => {
	const live = { deviceId: 7, serverId: 'osmand', viewFrom: FROM, viewTo: null, shows: ALL };

	beforeEach(() => {
		m.relay.mockResolvedValue(null);
		m.validate.mockResolvedValue(live);
		m.lod.mockResolvedValue({
			positions: [{ ts: FROM.getTime() + 1000, lat: 1, lng: 2 }],
			level: 12,
			detail: '4096m'
		});
	});

	it('to a device that sends straight here serves the track from our own tables', async () => {
		m.pushed.mockResolvedValue(true);
		const res = await GET(event('zoom=4'));
		expect(res.status).toBe(200);
		expect((await res.json()).positions).toHaveLength(1);
		expect(m.pushed).toHaveBeenCalledWith('osmand', 7);
		expect(m.lod.mock.calls[0][0]).toBe('osmand');
		expect(m.prefill).not.toHaveBeenCalled();
	});

	it('to a device of a removed connection is refused', async () => {
		m.pushed.mockResolvedValue(false);
		await expect(GET(event('zoom=4'))).rejects.toMatchObject({ status: 503 });
		expect(m.lod).not.toHaveBeenCalled();
	});
});

describe('a link that is over', () => {
	it('answers 410 and reads nothing', async () => {
		m.validate.mockResolvedValue(null);
		m.over.mockResolvedValue(true);
		await expect(GET(event('zoom=4'))).rejects.toMatchObject({ status: 410 });
		expect(m.lod).not.toHaveBeenCalled();
	});
});

describe('what the switches leave out', () => {
	const scope = { deviceId: 7, serverId: 'alpha', viewFrom: FROM, viewTo: TO };

	it('speed off: no speed on any position and no top speed', async () => {
		m.validate.mockResolvedValue({ ...scope, shows: { ...ALL, speed: false } });
		m.lod.mockResolvedValue({
			positions: [{ ts: FROM.getTime() + 1000, lat: 1, lng: 2, speed: 77 }],
			level: 12,
			detail: '4096m'
		});
		const body = await (await GET(event('zoom=4'))).text();
		expect(body).not.toContain('"speed"');
		expect(body).not.toContain('124');
		expect(JSON.parse(body).metadata.maxKmh).toBeNull();
	});

	it('a hidden end with nothing outside it: no position and no totals', async () => {
		m.validate.mockResolvedValue({ ...scope, shows: { ...ALL, ends: false } });
		// a drive that never gets away from its start
		const still = [-1, 0, 1, 2].map((i) => ({ ts: FROM.getTime() + i * 1000, lat: 1, lng: 2 }));
		m.query.mockImplementation(async (sql: string, params: unknown[]) => ({
			rows: fakeShareRows(still, sql, params)
		}));
		const { positions, metadata } = await (await GET(event('zoom=4'))).json();
		expect(positions).toEqual([]);
		expect(metadata.distanceKm).toBeNull();
		expect(m.lod).not.toHaveBeenCalled();
		expect(m.stats).not.toHaveBeenCalled();
	});
});

describe('a link with its start hidden', () => {
	// Invented: a way north from (10, 20), one fix a minute, about 111 m apart.
	const north = (steps: number) => ({ lat: 10 + steps * 0.001, lng: 20 });
	let from: number;
	let places = 0;

	const scope = (over: object = {}) => ({
		deviceId: 7,
		serverId: 'alpha',
		viewFrom: new Date(from),
		viewTo: null,
		createdBy: 1,
		shows: { ...ALL, ends: false, to: 1 },
		...over
	});
	/** The car's newest fix, at these steps north. */
	const carAt = (steps: number, ts = Date.now()) => {
		const { lat, lng } = north(steps);
		m.lastFix.mockResolvedValue({ ts, lat, lon: lng, speedKmh: 40, courseDeg: 0 });
	};
	const ahead = async (over: object = {}) => {
		m.validate.mockResolvedValue(scope(over));
		return (await (await GET(event('zoom=12&ahead=1'))).json()).ahead;
	};

	beforeEach(() => {
		_resetShareWindows();
		from = Date.now() - 20 * 60_000;
		const fixes = Array.from({ length: 11 }, (_, i) => ({
			ts: from + i * 60_000,
			...north(i),
			speed: 40
		}));
		// The device stood at its start before the window.
		const stood = [{ ...fixes[0], ts: from - 60_000 }, ...fixes];
		// A place of its own for each test: the way ahead is kept by car and place.
		const place = { lat: 10.03 + ++places * 0.01, lon: 20, radiusM: 100 };
		m.query.mockImplementation(async (sql: string, params: unknown[]) => {
			if (/FROM km_places/.test(sql)) return { rows: [place] };
			if (/SELECT lon::float8 AS lon/.test(sql)) return { rows: [] };
			return { rows: fakeShareRows(stood, sql, params) };
		});
		// An earlier drive that passes the start on its way to the place.
		m.passes.mockResolvedValue([
			{
				fixes: new Float64Array(
					[10, 10.001, 0, 10, 10.02, 30, place.lat].flatMap((lat, i) => [20, lat, i * 20 + 20])
				)
			}
		]);
	});

	it('asks the tail from just before the window when the archive has nothing of it', async () => {
		// A finished window asked up to its own end reads the tail.
		m.validate.mockResolvedValue(scope({ viewTo: new Date(from + 600_000), shows: ALL }));
		m.lod.mockResolvedValue({ positions: [], level: 12, detail: '4096m' });
		await GET(event('zoom=4'));
		expect(m.tail.mock.calls[0][2]).toBe(from - 1);
	});

	it('sends no position back at the start and hands the areas to the totals', async () => {
		m.validate.mockResolvedValue(scope());
		m.lod.mockResolvedValue({
			positions: [6, 1, 0, 8].map((n, i) => ({ ts: from + (11 + i) * 60_000, ...north(n) })),
			level: 12,
			detail: '4096m'
		});
		const { positions, metadata } = await (await GET(event('zoom=4'))).json();
		expect(positions.map((p: { lat: number }) => p.lat)).toEqual([north(6).lat, north(8).lat]);
		expect(metadata.pointCount).toBe(2);
		expect(m.stats.mock.calls[0][4]).toContainEqual(areaOf(north(0)));
	});

	it('gets no way ahead from the hidden start, though another link filled the cache', async () => {
		carAt(1);
		expect(await ahead({ shows: { ...ALL, to: 1 } })).toBeDefined();
		expect(await ahead()).toBeUndefined();
	});

	it('gets no way ahead to a place in a hidden area, only the line elsewhere', async () => {
		carAt(5);
		const query = m.query.getMockImplementation()!;
		m.query.mockImplementation(async (sql: string, params: unknown[]) =>
			/FROM km_places/.test(sql)
				? { rows: [{ lat: 10.001, lon: 20, radiusM: 100 }] }
				: query(sql, params)
		);
		expect(await ahead()).toBeUndefined();
		expect(m.passes).not.toHaveBeenCalled();
	});

	it('gets none computed for a position from before its window', async () => {
		carAt(5, from - 60_000);
		expect(await ahead({ shows: { ...ALL, to: 1 } })).toBeUndefined();
	});

	it('gets the way from a visible spot, without the hidden part and without where it was computed', async () => {
		carAt(5);
		const way = await ahead();
		expect(Object.keys(way).sort()).toEqual(['arrivesAt', 'line']);
		expect(way.line.length).toBeGreaterThan(1);
		for (const [lng, lat] of way.line)
			expect(inCircles({ lat, lng }, [areaOf(north(0))])).toBe(false);
	});
});
