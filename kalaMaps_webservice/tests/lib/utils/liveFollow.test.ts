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
	it('picks the live server device when ids collide', () => {
		expect(followedRow(DEVICES, 1, 20)?.name).toBe('Live server');
		expect(followedRow(DEVICES, 1, 10)?.name).toBe('Other server');
	});
	it('takes the first row while the live server is unknown', () => {
		expect(followedRow(DEVICES, 1, null)?.name).toBe('Other server');
	});
	it('is null for no device, an unknown id or a server without it', () => {
		expect(followedRow(DEVICES, null, 20)).toBeNull();
		expect(followedRow(DEVICES, 9, 20)).toBeNull();
		expect(followedRow(DEVICES, 2, 10)).toBeNull();
		expect(followedRow(undefined, 1, 20)).toBeNull();
	});
	it('names from the row, then the live frame, else null', () => {
		expect(followedName(DEVICES[1], 1, { 1: { name: 'Frame' } })).toBe('Live server');
		expect(followedName(null, 1, { 1: { name: 'Frame' } })).toBe('Frame');
		expect(followedName(null, 1, {})).toBeNull();
		expect(followedName(DEVICES[1], null, {})).toBeNull();
	});
});

function fakeFly() {
	return { reset: vi.fn(), seed: vi.fn(), tick: vi.fn() };
}
const asFly = (f: ReturnType<typeof fakeFly>) => f as unknown as FlyByEngine;
const pos = (deviceId: number, t = 1) => ({ deviceId, fixTime: t }) as never;
const fix = (deviceId: number, t: number) => ({ deviceId, t, lon: 8, lat: 47 }) as never;
function live(positions: Record<number, unknown>) {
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
		followDevice.set(5);
		liveBridge.set({ seq: 1, positions: [fix(5, 1)] });
		live({ 5: pos(5) });
		const feed = createLiveFeed(asFly(fly), { onDeviceChange });
		followDevice.set(6);
		expect(fly.reset).not.toHaveBeenCalled();
		expect(fly.seed).not.toHaveBeenCalled();
		expect(fly.tick).not.toHaveBeenCalled();
		expect(onDeviceChange).not.toHaveBeenCalled();
		const stop = feed.start();
		expect(onDeviceChange).toHaveBeenCalledWith(6);
		stop();
	});

	it('resets on a device change, calls back, and ticks that device', () => {
		const fly = fakeFly();
		const onDeviceChange = vi.fn();
		const feed = createLiveFeed(asFly(fly), { onDeviceChange });
		const stop = feed.start();
		fly.reset.mockClear();
		onDeviceChange.mockClear();
		followDevice.set(5);
		expect(fly.reset).toHaveBeenCalledTimes(1);
		expect(onDeviceChange).toHaveBeenCalledWith(5);
		live({ 5: pos(5), 6: pos(6) });
		expect(fly.tick).toHaveBeenLastCalledWith(pos(5));
		stop();
	});

	it('seeds once per bridge batch with only the followed device fixes', () => {
		const fly = fakeFly();
		const feed = createLiveFeed(asFly(fly));
		const stop = feed.start();
		followDevice.set(5);
		liveBridge.set({ seq: 1, positions: [fix(5, 1), fix(6, 2), fix(5, 3)] });
		expect(fly.seed).toHaveBeenCalledTimes(1);
		expect(fly.seed).toHaveBeenLastCalledWith([fix(5, 1), fix(5, 3)]);
		live({ 5: pos(5) });
		live({ 5: pos(5, 2) });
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
		followDevice.set(5);
		expect(fly.seed).toHaveBeenCalledTimes(1);
		stop();
	});

	it('does nothing while disabled, and does not reset on off/on with the same device', () => {
		const fly = fakeFly();
		const feed = createLiveFeed(asFly(fly), { enabled: false });
		const stop = feed.start();
		followDevice.set(5);
		live({ 5: pos(5) });
		expect(fly.reset).not.toHaveBeenCalled();
		expect(fly.tick).not.toHaveBeenCalled();
		feed.setEnabled(true);
		expect(fly.reset).toHaveBeenCalledTimes(1);
		expect(fly.tick).toHaveBeenCalledTimes(1);
		feed.setEnabled(false);
		feed.setEnabled(true);
		expect(fly.reset).toHaveBeenCalledTimes(1);
		feed.setEnabled(false);
		followDevice.set(7);
		expect(fly.reset).toHaveBeenCalledTimes(1);
		feed.setEnabled(true);
		expect(fly.reset).toHaveBeenCalledTimes(2);
		stop();
	});

	it('stops feeding after the unsubscribe', () => {
		const fly = fakeFly();
		const feed = createLiveFeed(asFly(fly));
		const stop = feed.start();
		followDevice.set(5);
		stop();
		fly.reset.mockClear();
		fly.tick.mockClear();
		followDevice.set(6);
		live({ 6: pos(6) });
		liveBridge.set({ seq: 9, positions: [fix(6, 1)] });
		expect(fly.reset).not.toHaveBeenCalled();
		expect(fly.tick).not.toHaveBeenCalled();
		expect(fly.seed).not.toHaveBeenCalledWith([fix(6, 1)]);
	});
});
