import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
	validate: vi.fn(),
	relay: vi.fn(),
	lod: vi.fn(),
	tail: vi.fn(),
	dist: vi.fn(),
	prefill: vi.fn()
}));

vi.mock('$lib/server/security/shareToken', () => ({
	validateShareToken: m.validate,
	shareGateOpen: () => true
}));
vi.mock('$lib/shared/relayDb', () => ({ resolveShareRelay: m.relay }));
vi.mock('$lib/server/storage/kalamapsDb', () => ({
	queryLodTrack: m.lod,
	queryLiveTail: m.tail,
	queryWindowDistanceKm: m.dist,
	projectTraccarTail: () => [],
	prefillDevice: m.prefill,
	reachesLiveEdge: () => false
}));

import { GET } from '../../../src/routes/tripshare/[token]/track/+server';
import { _resetForTests } from '../../../src/lib/server/security/rateLimiter';

const FROM = new Date('2026-01-01T00:00:00Z');
const TO = new Date('2026-01-02T00:00:00Z');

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
	m.validate.mockResolvedValue({ deviceId: 7, serverId: 'alpha', viewFrom: FROM, viewTo: TO });
	m.relay.mockResolvedValue({ serverId: 'alpha' });
	m.lod.mockResolvedValue({ positions: [], level: 12, detail: '4096m' });
	m.dist.mockResolvedValue(12.5);
});

const zoomPassed = () => m.lod.mock.calls[0][4] as number;

describe('GET /tripshare/[token]/track', () => {
	it('a bbox request skips the window distance and keeps its zoom', async () => {
		const res = await GET(event('bbox=8.4,46.9,8.5,47.0&zoom=15'));
		expect(zoomPassed()).toBe(15);
		expect(m.dist).not.toHaveBeenCalled();
		expect((await res.json()).metadata.distanceKm).toBeNull();
	});

	it('an overview (no bbox, zoom <= 6) computes the distance for the token window', async () => {
		const res = await GET(event('zoom=4'));
		expect(m.dist).toHaveBeenCalledTimes(1);
		expect(m.dist.mock.calls[0].slice(2)).toEqual([FROM, TO]);
		expect((await res.json()).metadata.distanceKm).toBe(12.5);
	});

	it('a fine-zoom request without bbox skips the distance too', async () => {
		await GET(event('zoom=14'));
		expect(m.dist).not.toHaveBeenCalled();
	});

	it('a whole-world bbox resolves to a coarse tier, not the finest', async () => {
		await GET(event('bbox=-180,-85,180,85&zoom=22'));
		expect(zoomPassed()).toBeLessThanOrEqual(6);
	});

	it('clamps zoom to [0, 24]', async () => {
		await GET(event('zoom=99'));
		expect(zoomPassed()).toBe(24);
		m.lod.mockClear();
		await GET(event('zoom=-5'));
		expect(zoomPassed()).toBe(0);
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
