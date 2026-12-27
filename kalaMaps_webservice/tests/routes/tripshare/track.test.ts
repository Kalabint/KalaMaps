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
	lastFix: vi.fn()
}));
vi.mock('$lib/server/storage/lastFix', () => ({ queryLastFix: m.lastFix }));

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
			expect(m.stats.mock.calls[0].slice(2)).toEqual([FROM, TO]);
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
		m.query.mockResolvedValue({
			rows: [0, 1, 2].map((i) => ({ ts: FROM.getTime() + i * 1000, lat: 1, lng: 2, speed: 0 }))
		});
		const { positions, metadata } = await (await GET(event('zoom=4'))).json();
		expect(positions).toEqual([]);
		expect(metadata.distanceKm).toBeNull();
		expect(m.lod).not.toHaveBeenCalled();
		expect(m.stats).not.toHaveBeenCalled();
	});
});
