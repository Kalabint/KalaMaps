import { describe, it, expect, beforeEach, vi } from 'vitest';
import { LiveData, followDevice, liveBridge } from '$lib/stores/shared';
import { createLiveFeed, followedName, followedRow } from '$lib/utils/liveFollow';
import type { FlyByEngine } from '$lib/utils/flybyEngine';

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
	return { reset: vi.fn(), seed: vi.fn(), tick: vi.fn() };
}
const asFly = (f: ReturnType<typeof fakeFly>) => f as unknown as FlyByEngine;
const SRV = 's';
const pos = (deviceId: number, t = 1) => ({ deviceId, serverId: SRV, fixTime: t }) as never;
const fix = (deviceId: number, t: number, serverId = SRV) =>
	({ deviceId, serverId, t, lon: 8, lat: 47 }) as never;
function live(positions: Record<string, unknown>) {
	LiveData.set({ devices: {}, positions, events: [] } as never);
}

describe('createLiveFeed', () => {
	beforeEach(() => {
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

	it('resets on a device change, calls back, and ticks that device', () => {
		const fly = fakeFly();
		const onDeviceChange = vi.fn();
		const feed = createLiveFeed(asFly(fly), { onDeviceChange });
		const stop = feed.start();
		fly.reset.mockClear();
		onDeviceChange.mockClear();
		followDevice.set('s:5');
		expect(fly.reset).toHaveBeenCalledTimes(1);
		expect(onDeviceChange).toHaveBeenCalledWith('s:5');
		live({ 's:5': pos(5), 's:6': pos(6) });
		expect(fly.tick).toHaveBeenLastCalledWith(pos(5));
		stop();
	});

	it('seeds once per bridge batch with only the followed device fixes', () => {
		const fly = fakeFly();
		const feed = createLiveFeed(asFly(fly));
		const stop = feed.start();
		followDevice.set('s:5');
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

	it('seeds an existing batch when the device is picked, once', () => {
		const fly = fakeFly();
		liveBridge.set({ seq: 3, positions: [fix(5, 1)] });
		const feed = createLiveFeed(asFly(fly));
		const stop = feed.start();
		expect(fly.seed).not.toHaveBeenCalled();
		followDevice.set('s:5');
		expect(fly.seed).toHaveBeenCalledTimes(1);
		stop();
	});

	it('does nothing while disabled, and does not reset on off/on with the same device', () => {
		const fly = fakeFly();
		const feed = createLiveFeed(asFly(fly), { enabled: false });
		const stop = feed.start();
		followDevice.set('s:5');
		live({ 's:5': pos(5) });
		expect(fly.reset).not.toHaveBeenCalled();
		expect(fly.tick).not.toHaveBeenCalled();
		feed.setEnabled(true);
		expect(fly.reset).toHaveBeenCalledTimes(1);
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

	it('seeds and ticks only the followed server\'s device when two servers share an id', () => {
		const fly = fakeFly();
		const stop = createLiveFeed(asFly(fly)).start();
		followDevice.set('t:5');
		liveBridge.set({ seq: 1, positions: [fix(5, 1, 's'), fix(5, 2, 't'), fix(5, 3, 's')] });
		expect(fly.seed).toHaveBeenLastCalledWith([fix(5, 2, 't')]);
		const other = { deviceId: 5, serverId: 't', fixTime: 9 } as never;
		live({ 's:5': pos(5), 't:5': other });
		expect(fly.tick).toHaveBeenLastCalledWith(other);
		stop();
	});
});
