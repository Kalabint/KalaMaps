import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { get } from 'svelte/store';
import {
	LiveData,
	deviceCategories,
	liveBridge,
	websocket_connection_lost
} from '$lib/stores/shared';

const seedTrail = vi.fn();
vi.mock('$lib/utils/live/dataProcessing', () => ({ seedTrail: (...a: unknown[]) => seedTrail(...a) }));

const { startLiveBackfill, OVERLAP_MS } = await import('$lib/utils/live/liveBackfill');

/** One answer per request, resolved by the test: the in-flight rule is under test. */
interface Pending {
	url: string;
	answer: (positions: { deviceId: number; serverId?: string; fixTime: string }[]) => Promise<void>;
	fail: () => Promise<void>;
}
let requests: Pending[] = [];
const flush = () => new Promise((r) => setTimeout(r, 0));

function stubFetch() {
	requests = [];
	vi.stubGlobal(
		'fetch',
		vi.fn(
			(url: string, init?: RequestInit) =>
				new Promise<Response>((resolve, reject) => {
					init?.signal?.addEventListener('abort', () =>
						reject(new DOMException('aborted', 'AbortError'))
					);
					requests.push({
						url,
						answer: async (positions) => {
							resolve(
								new Response(
									JSON.stringify({
										serverId: 's',
										positions,
										categories: { [positions[0]?.deviceId ?? 0]: 'car' }
									})
								)
							);
							await flush();
						},
						fail: async () => {
							reject(new TypeError('Failed to fetch'));
							await flush();
						}
					});
				})
		)
	);
}

let visibility: DocumentVisibilityState = 'visible';
function setVisibility(v: DocumentVisibilityState) {
	visibility = v;
	document.dispatchEvent(new Event('visibilitychange'));
}

const T = Date.parse('2026-11-30T08:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();
/** The socket's latest fix per device. */
function hold(...fixes: [deviceId: number, t: number][]) {
	LiveData.set({
		devices: {},
		positions: Object.fromEntries(
			fixes.map(([deviceId, t]) => [
				`s:${deviceId}`,
				{ id: t, deviceId, serverId: 's', longitude: 8, latitude: 47, fixTime: iso(t) }
			])
		),
		events: []
	});
}
const fromOf = (url: string) => new URL(url, 'http://x').searchParams.get('from');

describe('startLiveBackfill', () => {
	let stop = () => {};

	beforeEach(() => {
		Object.defineProperty(document, 'visibilityState', {
			configurable: true,
			get: () => visibility
		});
		visibility = 'visible';
		websocket_connection_lost.set(false);
		liveBridge.set({ seq: 0, positions: [] });
		deviceCategories.set({});
		hold();
		seedTrail.mockReset();
		stubFetch();
	});

	afterEach(() => {
		stop();
		vi.unstubAllGlobals();
	});

	it('fetches the load window without `from` and publishes it as one batch, never into LiveData', async () => {
		hold([1, T]);
		const before = get(LiveData);
		stop = startLiveBackfill();
		expect(requests.map((r) => r.url)).toEqual(['/api/live-bridge']);
		const batch = [{ deviceId: 1, fixTime: iso(T - 5000) }];
		await requests[0].answer(batch);
		expect(get(liveBridge)).toEqual({
			seq: 1,
			positions: batch.map((p) => ({ ...p, serverId: 's' }))
		});
		expect(get(deviceCategories)).toEqual({ 's:1': 'car' });
		expect(seedTrail).toHaveBeenCalledWith(batch.map((p) => ({ ...p, serverId: 's' })));
		expect(get(LiveData)).toBe(before);
	});

	it("a position's own serverId wins over the answer's", async () => {
		stop = startLiveBackfill();
		await requests[0].answer([
			{ deviceId: 1, fixTime: iso(T) },
			{ deviceId: 4, serverId: 'osmand', fixTime: iso(T) }
		]);
		expect(get(liveBridge).positions.map((p) => [p.serverId, p.deviceId])).toEqual([
			['s', 1],
			['osmand', 4]
		]);
		expect(seedTrail).toHaveBeenCalledWith(get(liveBridge).positions);
	});

	it('socket loss then reopen: from = the newest fix held over all devices, minus the overlap', async () => {
		hold([1, T - 30_000], [2, T]);
		stop = startLiveBackfill();
		await requests[0].answer([]);
		websocket_connection_lost.set(true);
		// The keyframe on reconnect moves LiveData on; the gap started where it was.
		hold([1, T + 600_000], [2, T + 600_000]);
		expect(requests).toHaveLength(1);
		websocket_connection_lost.set(false);
		expect(requests).toHaveLength(2);
		expect(Number(fromOf(requests[1].url))).toBe(T - OVERLAP_MS);
		await requests[1].answer([{ deviceId: 2, fixTime: iso(T + 300_000) }]);
		expect(get(liveBridge).seq).toBe(2);
		// The gap is closed: reopening again with nothing missed fetches nothing.
		setVisibility('visible');
		window.dispatchEvent(new Event('online'));
		expect(requests).toHaveLength(2);
	});

	it('hidden then visible fetches from the newest fix held when it was hidden', async () => {
		hold([1, T]);
		stop = startLiveBackfill();
		await requests[0].answer([]);
		setVisibility('hidden');
		hold([1, T + 1000]);
		setVisibility('visible');
		expect(Number(fromOf(requests[1].url))).toBe(T - OVERLAP_MS);
	});

	it('offline then online fetches; online alone does not', async () => {
		hold([1, T]);
		stop = startLiveBackfill();
		await requests[0].answer([]);
		window.dispatchEvent(new Event('online'));
		expect(requests).toHaveLength(1);
		window.dispatchEvent(new Event('offline'));
		window.dispatchEvent(new Event('online'));
		expect(Number(fromOf(requests[1].url))).toBe(T - OVERLAP_MS);
	});

	it('nothing held yet: the gap starts at the clock', async () => {
		const clock = vi.spyOn(Date, 'now').mockReturnValue(T);
		try {
			stop = startLiveBackfill();
			await requests[0].answer([]);
			setVisibility('hidden');
			setVisibility('visible');
			expect(Number(fromOf(requests[1].url))).toBe(T - OVERLAP_MS);
		} finally {
			clock.mockRestore();
		}
	});

	it('one request in flight: a newer gap is asked once it lands, from where it started', async () => {
		hold([1, T]);
		stop = startLiveBackfill();
		await requests[0].answer([]);
		setVisibility('hidden');
		setVisibility('visible'); // request 1 in flight from T
		hold([1, T + 60_000]);
		setVisibility('hidden');
		setVisibility('visible');
		hold([1, T + 120_000]);
		setVisibility('hidden');
		setVisibility('visible');
		expect(requests).toHaveLength(2);
		await requests[1].answer([]);
		// One follow-up for both recoveries, from the first gap that opened after the request.
		expect(requests).toHaveLength(3);
		expect(Number(fromOf(requests[2].url))).toBe(T + 60_000 - OVERLAP_MS);
		await requests[2].answer([]);
		expect(requests).toHaveLength(3);
	});

	it('a failed fetch keeps its gap: the next recovery asks from the earliest start', async () => {
		hold([1, T]);
		stop = startLiveBackfill();
		await requests[0].answer([]);
		setVisibility('hidden');
		setVisibility('visible');
		hold([1, T + 60_000]);
		setVisibility('hidden'); // a newer gap while the first request runs
		await requests[1].fail();
		expect(requests).toHaveLength(2);
		setVisibility('visible');
		expect(Number(fromOf(requests[2].url))).toBe(T - OVERLAP_MS);
	});

	it('socket still down when the answer lands: the reopen continues from the newest fix it brought', async () => {
		hold([1, T]);
		stop = startLiveBackfill();
		await requests[0].answer([]);
		websocket_connection_lost.set(true);
		window.dispatchEvent(new Event('online')); // network back, socket still in its backoff
		expect(Number(fromOf(requests[1].url))).toBe(T - OVERLAP_MS);
		await requests[1].answer([
			{ deviceId: 1, fixTime: iso(T + 10_000) },
			{ deviceId: 2, fixTime: iso(T + 40_000) }
		]);
		websocket_connection_lost.set(false);
		expect(Number(fromOf(requests[2].url))).toBe(T + 40_000 - OVERLAP_MS);
	});

	it('stopped: no more requests, and an answer in flight is dropped', async () => {
		hold([1, T]);
		stop = startLiveBackfill();
		stop();
		await requests[0].answer([{ deviceId: 1, fixTime: iso(T) }]);
		expect(get(liveBridge).seq).toBe(0);
		setVisibility('hidden');
		setVisibility('visible');
		websocket_connection_lost.set(true);
		websocket_connection_lost.set(false);
		expect(requests).toHaveLength(1);
	});
});
