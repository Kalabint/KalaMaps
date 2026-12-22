import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { LiveData, followDevice, liveBridge } from '$lib/stores/shared';
import {
	createLiveFeed,
	followedName,
	followedRow,
	followLinked,
	HOLD_FIRST_MS,
	HOLD_MS
} from '$lib/utils/liveFollow';
import { liveServerId } from '$lib/stores/deviceInfo';
import { get, type Writable } from 'svelte/store';
import { OVERLAP_MS } from '$lib/utils/live/liveBackfill';
import { LIVE_TRAIL_MAX_AGE_MS } from '$lib/shared/liveTrail';
import type { FlyByEngine } from '$lib/utils/flybyEngine';

vi.mock('$lib/stores/deviceInfo', async () => {
	const { writable } = await import('svelte/store');
	return { liveServerId: writable(null) };
});

const seedTrail = vi.fn();
vi.mock('$lib/utils/live/dataProcessing', () => ({ seedTrail: (...a: unknown[]) => seedTrail(...a) }));

const DEVICES = [
	{ id: 1, serverId: 10, name: 'Other server' },
	{ id: 1, serverId: 20, name: 'Live server' },
	{ id: 2, serverId: 20, name: 'Second' }
];

describe('followedRow / followedName', () => {
	it('picks the row of the followed ref when ids collide', () => {
		expect(followedRow(DEVICES, '20:1')?.name).toBe('Live server');
		expect(followedRow(DEVICES, '10:1')?.name).toBe('Other server');
	});
	it('is null for no device, an unknown id or a server without it', () => {
		expect(followedRow(DEVICES, null)).toBeNull();
		expect(followedRow(DEVICES, '20:9')).toBeNull();
		expect(followedRow(DEVICES, '10:2')).toBeNull();
		expect(followedRow(undefined, '20:1')).toBeNull();
	});
	it('names from the row, then the live frame, else null', () => {
		expect(followedName(DEVICES[1], '20:1', { '20:1': { name: 'Frame' } })).toBe('Live server');
		expect(followedName(null, '20:1', { '20:1': { name: 'Frame' } })).toBe('Frame');
		expect(followedName(null, '20:1', {})).toBeNull();
		expect(followedName(DEVICES[1], null, {})).toBeNull();
	});
	it('keeps the same id on two servers apart in the live frame names', () => {
		const frames = { '10:1': { name: 'A frame' }, '20:1': { name: 'B frame' } };
		expect(followedName(null, '10:1', frames)).toBe('A frame');
		expect(followedName(null, '20:1', frames)).toBe('B frame');
	});
});

function fakeFly() {
	const detach = vi.fn();
	return {
		reset: vi.fn(),
		seed: vi.fn(),
		tick: vi.fn(),
		attach: vi.fn(() => detach),
		detach,
		device: null as string | null,
		newestT: null as number | null
	};
}

/** The per-device requests, each answered or failed by the test. */
let requests: {
	url: string;
	signal: AbortSignal;
	answer: (positions: unknown[]) => Promise<void>;
	fail: () => Promise<void>;
}[] = [];
const flush = () => new Promise((r) => setTimeout(r, 0));
function stubFetch() {
	requests = [];
	vi.stubGlobal(
		'fetch',
		vi.fn(
			(url: string, init: RequestInit) =>
				new Promise<Response>((resolve, reject) => {
					const signal = init.signal!;
					signal.addEventListener('abort', () => reject(new DOMException('a', 'AbortError')));
					requests.push({
						url,
						signal,
						answer: async (positions) => {
							resolve(new Response(JSON.stringify({ serverId: SRV, positions })));
							await flush();
							await flush();
						},
						fail: async () => {
							resolve(new Response('', { status: 502 }));
							await flush();
						}
					});
				})
		)
	);
}
/** Answer the running request with nothing: the held ticks and batches go through. */
const answered = () => requests[requests.length - 1].answer([]);
const asFly = (f: ReturnType<typeof fakeFly>) => f as unknown as FlyByEngine;
const SRV = 's';
const pos = (deviceId: number, t = 1) => ({ deviceId, serverId: SRV, fixTime: t }) as never;
const fix = (deviceId: number, t: number, serverId = SRV) =>
	({ deviceId, serverId, t, lon: 8, lat: 47 }) as never;
function live(positions: Record<string, unknown>) {
	LiveData.set({ devices: {}, positions, events: [] } as never);
}

describe('createLiveFeed', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	beforeEach(() => {
		stubFetch();
		seedTrail.mockReset();
		followDevice.set(null);
		liveBridge.set({ seq: 0, positions: [] });
		live({});
	});

	it('feeds nothing and calls nothing before start()', () => {
		const fly = fakeFly();
		const onDeviceChange = vi.fn();
		followDevice.set('s:5');
		liveBridge.set({ seq: 1, positions: [fix(5, 1)] });
		live({ 's:5': pos(5) });
		const feed = createLiveFeed(asFly(fly), { onDeviceChange });
		followDevice.set('s:6');
		expect(fly.reset).not.toHaveBeenCalled();
		expect(fly.seed).not.toHaveBeenCalled();
		expect(fly.tick).not.toHaveBeenCalled();
		expect(onDeviceChange).not.toHaveBeenCalled();
		const stop = feed.start();
		expect(onDeviceChange).toHaveBeenCalledWith('s:6');
		stop();
	});

	it('resets on a device change, calls back, and ticks that device', async () => {
		const fly = fakeFly();
		const onDeviceChange = vi.fn();
		const feed = createLiveFeed(asFly(fly), { onDeviceChange });
		const stop = feed.start();
		fly.reset.mockClear();
		onDeviceChange.mockClear();
		followDevice.set('s:5');
		expect(fly.reset).toHaveBeenCalledTimes(1);
		expect(onDeviceChange).toHaveBeenCalledWith('s:5');
		await answered();
		live({ 's:5': pos(5), 's:6': pos(6) });
		expect(fly.tick).toHaveBeenLastCalledWith(pos(5));
		stop();
	});

	it('seeds once per bridge batch with only the followed device fixes', async () => {
		const fly = fakeFly();
		const feed = createLiveFeed(asFly(fly));
		const stop = feed.start();
		followDevice.set('s:5');
		await answered();
		liveBridge.set({ seq: 1, positions: [fix(5, 1), fix(6, 2), fix(5, 3)] });
		expect(fly.seed).toHaveBeenCalledTimes(1);
		expect(fly.seed).toHaveBeenLastCalledWith([fix(5, 1), fix(5, 3)]);
		live({ 's:5': pos(5) });
		live({ 's:5': pos(5, 2) });
		expect(fly.seed).toHaveBeenCalledTimes(1);
		liveBridge.set({ seq: 2, positions: [fix(5, 4)] });
		expect(fly.seed).toHaveBeenCalledTimes(2);
		stop();
	});

	it('does not seed a batch published before the start', async () => {
		const fly = fakeFly();
		followDevice.set('s:5');
		liveBridge.set({ seq: 3, positions: [fix(5, 1)] });
		const stop = createLiveFeed(asFly(fly)).start();
		await answered();
		live({ 's:5': pos(5) });
		expect(fly.seed).not.toHaveBeenCalled();
		liveBridge.set({ seq: 4, positions: [fix(5, 2)] });
		expect(fly.seed).toHaveBeenCalledWith([fix(5, 2)]);
		stop();
	});

	it('asks for the followed device alone, without `from` when nothing is held', async () => {
		const fly = fakeFly();
		followDevice.set('s:5');
		live({ 's:5': pos(5) });
		const stop = createLiveFeed(asFly(fly)).start();
		expect(requests.map((r) => r.url)).toEqual(['/api/live-bridge?device=s%3A5']);
		expect(fly.tick).not.toHaveBeenCalled();
		await requests[0].answer([{ deviceId: 5, fixTime: 't' }]);
		// The history first: its oldest fix is the axis' zero.
		expect(fly.seed.mock.invocationCallOrder[0]).toBeLessThan(fly.tick.mock.invocationCallOrder[0]);
		const got = [{ deviceId: 5, fixTime: 't', serverId: SRV }];
		expect(fly.seed).toHaveBeenCalledWith(got);
		expect(seedTrail).toHaveBeenCalledWith(got);
		stop();
	});

	it('asks from the newest held fix, and ticks once the hole is filled', async () => {
		const fly = fakeFly();
		const held = Date.now() - 90_000;
		fly.device = 's:5';
		fly.newestT = held;
		followDevice.set('s:5');
		live({ 's:5': pos(5) });
		const stop = createLiveFeed(asFly(fly)).start();
		expect(fly.reset).not.toHaveBeenCalled();
		expect(requests[0].url).toBe(`/api/live-bridge?device=s%3A5&from=${held - OVERLAP_MS}`);
		live({ 's:5': pos(5, 2) });
		liveBridge.set({ seq: 1, positions: [fix(5, 9)] });
		expect(fly.tick).not.toHaveBeenCalled();
		expect(fly.seed).not.toHaveBeenCalled();
		await requests[0].answer([{ deviceId: 5, fixTime: 't' }]);
		expect(fly.seed.mock.calls).toEqual([
			[[{ deviceId: 5, fixTime: 't', serverId: SRV }]],
			[[fix(5, 9)]]
		]);
		expect(fly.tick.mock.calls).toEqual([[pos(5, 2)]]);
		expect(fly.seed.mock.invocationCallOrder[1]).toBeLessThan(fly.tick.mock.invocationCallOrder[0]);
		stop();
	});

	it('with nothing held the ticks wait only HOLD_FIRST_MS', () => {
		vi.useFakeTimers();
		const fly = fakeFly();
		followDevice.set('s:5');
		live({ 's:5': pos(5) });
		const stop = createLiveFeed(asFly(fly)).start();
		vi.advanceTimersByTime(HOLD_FIRST_MS - 1);
		expect(fly.tick).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(fly.tick).toHaveBeenCalledTimes(1);
		stop();
	});

	it('keeps the held trail when the request fails, and asks no more', async () => {
		const fly = fakeFly();
		fly.device = 's:5';
		fly.newestT = Date.now();
		followDevice.set('s:5');
		live({ 's:5': pos(5) });
		const stop = createLiveFeed(asFly(fly)).start();
		await requests[0].fail();
		expect(fly.tick).toHaveBeenCalledTimes(1);
		live({ 's:5': pos(5, 2) });
		expect(fly.tick).toHaveBeenCalledTimes(2);
		expect(fly.reset).not.toHaveBeenCalled();
		expect(requests).toHaveLength(1);
		stop();
	});

	it('a request that hangs holds the ticks only for HOLD_MS', () => {
		vi.useFakeTimers();
		const fly = fakeFly();
		fly.device = 's:5';
		fly.newestT = Date.now();
		followDevice.set('s:5');
		live({ 's:5': pos(5) });
		const stop = createLiveFeed(asFly(fly)).start();
		vi.advanceTimersByTime(HOLD_MS - 1);
		expect(fly.tick).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(fly.tick).toHaveBeenCalledTimes(1);
		stop();
	});

	it('aborts the request on a device change and on stop, detaching the engine', () => {
		const fly = fakeFly();
		followDevice.set('s:5');
		const stop = createLiveFeed(asFly(fly)).start();
		followDevice.set('s:6');
		expect(requests.map((r) => r.signal.aborted)).toEqual([true, false]);
		expect(fly.device).toBe('s:6');
		fly.detach.mockClear();
		stop();
		expect(requests[1].signal.aborted).toBe(true);
		expect(fly.detach).toHaveBeenCalledTimes(1);
	});

	it('resets a held trail older than LIVE_TRAIL_MAX_AGE_MS, and asks without `from`', () => {
		const fly = fakeFly();
		const onDeviceChange = vi.fn();
		fly.device = 's:5';
		fly.newestT = Date.now() - LIVE_TRAIL_MAX_AGE_MS - 1000;
		fly.reset.mockImplementation(() => (fly.newestT = null));
		followDevice.set('s:5');
		const stop = createLiveFeed(asFly(fly), { onDeviceChange }).start();
		expect(fly.reset).toHaveBeenCalledTimes(1);
		expect(onDeviceChange).toHaveBeenCalledWith('s:5');
		expect(requests[0].url).toBe('/api/live-bridge?device=s%3A5');
		stop();
	});

	it('does nothing while disabled, and does not reset on off/on with the same device', async () => {
		const fly = fakeFly();
		const feed = createLiveFeed(asFly(fly), { enabled: false });
		const stop = feed.start();
		followDevice.set('s:5');
		live({ 's:5': pos(5) });
		expect(fly.reset).not.toHaveBeenCalled();
		expect(fly.tick).not.toHaveBeenCalled();
		feed.setEnabled(true);
		expect(fly.reset).toHaveBeenCalledTimes(1);
		await answered();
		expect(fly.tick).toHaveBeenCalledTimes(1);
		feed.setEnabled(false);
		feed.setEnabled(true);
		expect(fly.reset).toHaveBeenCalledTimes(1);
		feed.setEnabled(false);
		followDevice.set('s:7');
		expect(fly.reset).toHaveBeenCalledTimes(1);
		feed.setEnabled(true);
		expect(fly.reset).toHaveBeenCalledTimes(2);
		stop();
	});

	it('stops feeding after the unsubscribe', () => {
		const fly = fakeFly();
		const feed = createLiveFeed(asFly(fly));
		const stop = feed.start();
		followDevice.set('s:5');
		stop();
		fly.reset.mockClear();
		fly.tick.mockClear();
		followDevice.set('s:6');
		live({ 's:6': pos(6) });
		liveBridge.set({ seq: 9, positions: [fix(6, 1)] });
		expect(fly.reset).not.toHaveBeenCalled();
		expect(fly.tick).not.toHaveBeenCalled();
		expect(fly.seed).not.toHaveBeenCalledWith([fix(6, 1)]);
	});

	it('seeds and ticks only the followed server\'s device when two servers share an id', async () => {
		const fly = fakeFly();
		const stop = createLiveFeed(asFly(fly)).start();
		followDevice.set('t:5');
		await answered();
		liveBridge.set({ seq: 1, positions: [fix(5, 1, 's'), fix(5, 2, 't'), fix(5, 3, 's')] });
		expect(fly.seed).toHaveBeenLastCalledWith([fix(5, 2, 't')]);
		const other = { deviceId: 5, serverId: 't', fixTime: 9 } as never;
		live({ 's:5': pos(5), 't:5': other });
		expect(fly.tick).toHaveBeenLastCalledWith(other);
		stop();
	});
});

describe('followLinked: the device a link names', () => {
	const server = liveServerId as unknown as Writable<string | null>;
	const devices = [
		{ serverId: 's', id: 5 },
		{ serverId: 's', id: 6 }
	];
	const url = new URL('http://km.test/statistics/live-delta?device=s:5');

	beforeEach(() => {
		followDevice.set(null);
		server.set(null);
		live({});
	});

	it('without a live server, follows once the device has a position', () => {
		const stop = followLinked(url, devices);
		live({ 's:6': pos(6) });
		expect(get(followDevice)).toBeNull();
		live({ 's:5': pos(5) });
		expect(get(followDevice)).toBe('s:5');
		// Decided once: an unfollow stays.
		followDevice.set(null);
		live({ 's:5': pos(5, 2) });
		expect(get(followDevice)).toBeNull();
		stop();
	});

	it('follows as soon as the live server is known', () => {
		const stop = followLinked(url, devices);
		server.set('s');
		expect(get(followDevice)).toBe('s:5');
		stop();
	});

	it('leaves a follow the user made meanwhile, also after it is dropped', () => {
		const stop = followLinked(url, devices);
		followDevice.set('s:6');
		live({ 's:5': pos(5) });
		expect(get(followDevice)).toBe('s:6');
		followDevice.set(null);
		server.set('s');
		expect(get(followDevice)).toBeNull();
		stop();
	});

	it('keeps a follow held in memory when the link names another device', () => {
		followDevice.set('s:6');
		server.set('s');
		const stop = followLinked(url, devices);
		live({ 's:5': pos(5) });
		expect(get(followDevice)).toBe('s:6');
		stop();
	});

	it('does not follow a device that is not live (another server, no position)', () => {
		const stop = followLinked(new URL('http://km.test/statistics/route-analysis?device=o:5'), [
			{ serverId: 'o', id: 5 }
		]);
		server.set('s');
		live({ 's:5': pos(5) });
		expect(get(followDevice)).toBeNull();
		stop();
	});

	it('does not follow a device the account is not authorised for', () => {
		const stop = followLinked(url, [{ serverId: 's', id: 6 }]);
		server.set('s');
		expect(get(followDevice)).toBeNull();
		stop();
	});
});
