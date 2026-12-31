import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
	validate: vi.fn(),
	relay: vi.fn(),
	query: vi.fn(),
	lod: vi.fn(),
	tail: vi.fn(),
	stats: vi.fn(),
	prefill: vi.fn(),
	project: vi.fn(),
	lastFix: vi.fn(),
	passes: vi.fn()
}));
vi.mock('$lib/server/storage/lastFix', () => ({ queryLastFix: m.lastFix }));
vi.mock('$lib/server/storage/passes', () => ({ queryPassTracks: m.passes }));
vi.mock('$lib/server/storage/drives', () => ({ queryWindowStats: m.stats }));

vi.mock('$lib/server/security/shareToken', () => ({
	validateShareToken: m.validate,
	shareGateOpen: () => true
}));
vi.mock('$lib/shared/relayDb', () => ({
	resolveShareRelay: m.relay
}));
vi.mock('$lib/server/storage/kalamapsDb', () => ({
	kmQuery: m.query,
	queryLodTrack: m.lod,
	queryLiveTail: m.tail,
	projectTraccarTail: m.project,
	prefillDevice: m.prefill,
	reachesLiveEdge: () => false
}));

import { GET } from '../../../src/routes/tripshare/[token]/track/+server';
import { _resetForTests } from '../../../src/lib/server/security/rateLimiter';
import { FIT_ZOOM } from '../../../src/lib/utils/tripReplayApi';

const FROM = new Date('2026-01-01T00:00:00Z');
const TO = new Date('2026-01-02T00:00:00Z');
/** What a link made without switches shows. */
const ALL = { name: false, speed: true, to: null };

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
	m.project.mockReturnValue([]);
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

// No connection row and a disabled one both resolve to no relay (relayDb.test).
describe('a link without a usable Traccar connection', () => {
	beforeEach(() => {
		m.relay.mockResolvedValue(null);
		m.lod.mockResolvedValue({
			positions: [{ ts: FROM.getTime() + 1000, lat: 1, lng: 2 }],
			level: 12,
			detail: '4096m'
		});
	});

	it.each([
		['a finished drive', TO],
		['a live link', null]
	])('serves %s from our own tables, without the Traccar prefill', async (_, viewTo) => {
		m.validate.mockResolvedValue({
			deviceId: 7,
			serverId: 'alpha',
			viewFrom: FROM,
			viewTo,
			shows: ALL
		});
		const res = await GET(event('zoom=4'));
		expect(res.status).toBe(200);
		expect((await res.json()).positions).toHaveLength(1);
		expect(m.lod.mock.calls[0][0]).toBe('alpha');
		expect(m.prefill).not.toHaveBeenCalled();
	});

	it('refuses only a link that names no server while none can be told', async () => {
		m.validate.mockResolvedValue({
			deviceId: 7,
			serverId: null,
			viewFrom: FROM,
			viewTo: null,
			shows: ALL
		});
		await expect(GET(event('zoom=4'))).rejects.toMatchObject({ status: 503 });
		expect(m.lod).not.toHaveBeenCalled();
	});
});

describe('a link from "now" with the last known position', () => {
	// The link was made an hour ago; the device was last heard of three days before that.
	const made = Date.now() - 3_600_000;
	const last = { ts: made - 72 * 3_600_000, lat: 1.5, lng: 2.5 };
	const stored = { ts: last.ts, lat: 9, lon: 9, speedKmh: 0, courseDeg: null, altitudeM: null };
	const scope = (shows: object) => ({
		deviceId: 7,
		serverId: 'alpha',
		viewFrom: new Date(made),
		viewTo: null,
		shows: { ...ALL, ...shows }
	});
	const ask = async () => (await GET(event('zoom=4'))).json();

	beforeEach(() => {
		m.validate.mockResolvedValue(scope({ last }));
		m.lastFix.mockResolvedValue(stored);
	});

	it('sends the kept point apart from the empty track', async () => {
		const body = await ask();
		expect(body.positions).toEqual([]);
		expect(body.last).toEqual(last);
		// A later upload of an older fix moves neither.
		m.lastFix.mockResolvedValue({ ...stored, ts: made - 1000 });
		expect((await ask()).last).toEqual(last);
	});

	it('sends none with the switch off', async () => {
		m.validate.mockResolvedValue(scope({}));
		expect(await ask()).not.toHaveProperty('last');
	});

	it('drops it for the first fix of the window', async () => {
		m.lastFix.mockResolvedValue({ ...stored, ts: made + 1000 });
		const body = await ask();
		expect(body.positions).toHaveLength(1);
		expect(body).not.toHaveProperty('last');
	});

	it('reads the track from the moment of the link on', async () => {
		await ask();
		expect(m.lod.mock.calls[0][2]).toEqual(new Date(made));
		await GET(event(`zoom=4&from=${new Date(last.ts).toISOString()}`));
		expect(m.lod.mock.calls[1][2]).toEqual(new Date(made));
	});
});

describe('a link that is over', () => {
	it('answers 404 and reads nothing', async () => {
		m.validate.mockResolvedValue(null);
		await expect(GET(event('zoom=4'))).rejects.toMatchObject({ status: 404 });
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
});

describe('a live link with a way ahead', () => {
	// Invented: a way north from (10, 20), one fix a minute, about 111 m apart.
	const north = (steps: number) => ({ lat: 10 + steps * 0.001, lng: 20 });
	let from: number;
	let places = 0;

	const scope = () => ({
		deviceId: 7,
		serverId: 'alpha',
		viewFrom: new Date(from),
		viewTo: null,
		createdBy: 1,
		shows: { ...ALL, to: 1 }
	});
	/** The car's newest fix, at these steps north. */
	const carAt = (steps: number, ts = Date.now()) => {
		const { lat, lng } = north(steps);
		m.lastFix.mockResolvedValue({ ts, lat, lon: lng, speedKmh: 40, courseDeg: 0 });
	};
	const ask = async (query: string) => {
		m.validate.mockResolvedValue(scope());
		return (await GET(event(query))).json();
	};

	beforeEach(() => {
		from = Date.now() - 20 * 60_000;
		// A place of its own for each test: the way ahead is kept by car and place.
		const place = { lat: 10.03 + ++places * 0.01, lon: 20, radiusM: 100 };
		m.query.mockImplementation(async (sql: string) => ({
			rows: /FROM km_user_places/.test(sql) ? [place] : []
		}));
		// An earlier drive to the place.
		m.passes.mockResolvedValue([
			{
				fixes: new Float64Array(
					[10, 10.001, 0, 10, 10.02, 30, place.lat].flatMap((lat, i) => [20, lat, i * 20 + 20])
				)
			}
		]);
	});

	it('asks the tail from just before the window when the archive has nothing of it', async () => {
		m.lod.mockResolvedValue({ positions: [], level: 12, detail: '4096m' });
		m.validate.mockResolvedValue({ ...scope(), viewTo: new Date(from + 600_000) });
		await GET(event('zoom=4'));
		expect(m.tail.mock.calls[0][2]).toBe(from - 1);
	});

	it('gets the way without where it was computed', async () => {
		carAt(5);
		const way = (await ask('zoom=12&ahead=1')).ahead;
		expect(Object.keys(way).sort()).toEqual(['arrivesAt', 'line']);
		expect(way.line.length).toBeGreaterThan(1);
	});

	it('counts from a fix the connection has ahead of the database', async () => {
		carAt(4, Date.now() - 120_000);
		const newest = { ts: Date.now() - 2000, ...north(6), speed: 40, course: 0, alt: 0 };
		m.project.mockReturnValue([newest]);
		const way = (await ask('zoom=12&ahead=1')).ahead;
		expect(way.line[0]).toEqual([newest.lng, newest.lat]);
		expect(way.arrivesAt).toBeGreaterThan(Date.now());
	});

	it('gets none computed for a position from before its window', async () => {
		carAt(5, from - 60_000);
		expect((await ask('zoom=12&ahead=1')).ahead).toBeUndefined();
	});
});
