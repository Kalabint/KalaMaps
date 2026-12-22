// The switch between the two live pages, without a browser: page A feeds the
// shared engine and leaves, page B takes it over with other statistics. The
// engine, the corridor build and the feed are real; only the network is stubbed.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { get } from 'svelte/store';
import { LiveData, followDevice, liveBridge } from '$lib/stores/shared';
import { createLiveFeed, sharedFlyBy } from '$lib/utils/liveFollow';

vi.mock('$lib/utils/live/dataProcessing', () => ({ seedTrail: vi.fn() }));

const t0 = Date.now() - 120_000;
/** Fix i, ~38 m due east of the one before, a second later. */
const at = (i: number) => ({
	deviceId: 5,
	serverId: 's',
	longitude: 8 + i * 0.0005,
	latitude: 47,
	speed: 70,
	course: 90,
	fixTime: new Date(t0 + i * 1000).toISOString()
});
const drive = (i: number) =>
	LiveData.set({ devices: {}, positions: { 's:5': at(i) }, events: [] } as never);
const flush = () => new Promise((r) => setTimeout(r, 0));

/** What /api/live-bridge answers next; what route-stats was asked. */
let missed: ReturnType<typeof at>[] = [];
const asked: { accel?: boolean }[] = [];
const bridgeUrls: string[] = [];

function stubNetwork() {
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, init?: RequestInit) => {
			if (url.startsWith('/api/live-bridge')) {
				bridgeUrls.push(url);
				return new Response(JSON.stringify({ serverId: 's', positions: missed }));
			}
			if (url.startsWith('/api/route-stats')) {
				const body = JSON.parse(String(init!.body));
				asked.push(body);
				const edges = Array.from({ length: 96 }, (_, k) => k * 2);
				const cdf = edges.map((_, k) => (k <= 50 ? 0 : 1));
				return new Response(
					JSON.stringify({
						mode: 'speed',
						edges,
						...(body.accel ? { accel_edges: [-1, 0, 1] } : {}),
						cells_total: 1,
						cells_matched: 1,
						positions: [{ pos: 0, cum_km: 0, n: 120, t: 360, cdf }]
					})
				);
			}
			return new Response(JSON.stringify({ segments: [] }));
		})
	);
}

describe('switching between the live pages', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('a first follow answered quickly starts the axis at its oldest fix', async () => {
		stubNetwork();
		liveBridge.set({ seq: 0, positions: [] });
		missed = [0, 1, 2, 3].map(at);
		drive(3);
		followDevice.set('s:5');
		const fly = sharedFlyBy();
		const stop = createLiveFeed(fly).start();
		await vi.waitFor(() => expect(get(fly).trail).toHaveLength(4));
		expect(get(fly).trail[0].km).toBe(0);
		expect(get(fly).positionKm).toBeGreaterThan(0.1);
		stop();
		followDevice.set(null);
		fly.reset();
		missed = [];
	});

	it('keeps trail and corridor, asks only for the gap and swaps the statistics in', async () => {
		stubNetwork();
		liveBridge.set({ seq: 0, positions: [] });
		followDevice.set('s:5');

		// Page A: route analysis, no statistics of its own.
		const fly = sharedFlyBy();
		const stopA = createLiveFeed(fly).start();
		await flush();
		for (let i = 0; i <= 10; i++) {
			drive(i);
			await flush();
		}
		await vi.waitFor(() => expect(get(fly).corridor).not.toBeNull());

		const blanks: string[] = [];
		const unwatch = fly.subscribe((s) => {
			if (!s.trail.length) blanks.push('trail');
			if (!s.corridor) blanks.push('corridor');
		});
		stopA();
		const requestsLeft = asked.length;
		drive(15);
		await flush();
		expect(asked).toHaveLength(requestsLeft);
		const left = get(fly).trail.length;

		// Page B: live delta.
		missed = [11, 12, 13, 14, 15].map(at);
		const stopB = createLiveFeed(sharedFlyBy(), {
			statsBody: () => ({ accel: true })
		}).start();
		expect(sharedFlyBy()).toBe(fly);
		// At once: trail and corridor, before any answer.
		expect(get(fly).trail).toHaveLength(left);
		expect(get(fly).corridor).not.toBeNull();
		await vi.waitFor(() => expect(get(fly).accelEdges).not.toBeNull());
		await vi.waitFor(() => expect(get(fly).trail).toHaveLength(16));
		drive(16);
		await flush();

		expect(bridgeUrls.at(-1)).toContain(`from=${t0 + 10_000 - 60_000}`);
		expect(asked.at(-1)!.accel).toBe(true);
		expect(get(fly).trail.map((f) => f.t)).toEqual(
			Array.from({ length: 17 }, (_, i) => t0 + i * 1000)
		);
		// The hole was filled along the road, not squeezed behind a straight line.
		const km = get(fly).trail.map((f) => f.km);
		for (let i = 1; i < km.length; i++) expect(km[i] - km[i - 1]).toBeCloseTo(0.0379, 3);
		expect(blanks).toEqual([]);
		unwatch();
		stopB();
	});
});
