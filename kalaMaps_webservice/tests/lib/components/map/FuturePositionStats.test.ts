import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from '@testing-library/svelte';
import { tick } from 'svelte';
import { followDevice, LiveData } from '$lib/stores/shared';
import FuturePositionStats from '$lib/components/map/FuturePositionStats.svelte';

// The speed forecast polls while a device is followed. An open map tab once asked for
// the same standing position every 2 s for hours. It must ask only when something changed.
type Call = { url: string; signal?: AbortSignal; answer: (status: number) => Promise<void> };
let calls: Call[] = [];

const stats = { p05: 1, p25: 2, p50: 3, p75: 4, p95: 5, n: 100 };

function at(latitude: number, course = 90) {
	LiveData.update(
		(d) =>
			({ ...d, positions: { 'a:1': { latitude, longitude: 8.5, course, speed: 0 } } }) as never
	);
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date('2026-12-20T10:05:00Z'));
	calls = [];
	vi.stubGlobal('fetch', (url: string, init?: { signal: AbortSignal }) => {
		return new Promise((resolve, reject) => {
			init?.signal.addEventListener('abort', () =>
				reject(new DOMException('Aborted', 'AbortError'))
			);
			calls.push({
				url,
				signal: init?.signal,
				answer: async (status) => {
					resolve({
						ok: status === 200,
						status,
						json: async () => (status === 200 ? { current: stats } : { cell: 'x' })
					});
					await vi.advanceTimersByTimeAsync(0);
				}
			});
		});
	});
	at(47.3);
	followDevice.set('a:1' as never);
});

afterEach(() => {
	followDevice.set(null as never);
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('FuturePositionStats polling', () => {
	it.each([200, 404])('asks once for a standing device (answer %i)', async (status) => {
		render(FuturePositionStats);
		expect(calls).toHaveLength(1);
		await calls[0].answer(status);
		await vi.advanceTimersByTimeAsync(30 * 60 * 1000);
		expect(calls).toHaveLength(1);
	});

	it('asks again within 2 s when the position or the course changes', async () => {
		render(FuturePositionStats);
		await calls[0].answer(200);
		at(47.4);
		await vi.advanceTimersByTimeAsync(2000);
		expect(calls).toHaveLength(2);
		expect(calls[1].url).toContain('lat=47.4');
		await calls[1].answer(200);
		at(47.4, 180);
		await vi.advanceTimersByTimeAsync(2000);
		expect(calls).toHaveLength(3);
	});

	it('asks again when the hour changes', async () => {
		render(FuturePositionStats);
		await calls[0].answer(200);
		await vi.advanceTimersByTimeAsync(56 * 60 * 1000);
		expect(calls).toHaveLength(2);
	});

	it('never has two requests running', async () => {
		render(FuturePositionStats);
		at(47.4);
		await vi.advanceTimersByTimeAsync(60 * 1000);
		expect(calls).toHaveLength(1);
	});

	it('repeats a failed request at growing intervals, and recovers', async () => {
		render(FuturePositionStats);
		await calls[0].answer(502);
		await vi.advanceTimersByTimeAsync(3999);
		expect(calls).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(calls).toHaveLength(2);
		await calls[1].answer(502);
		await vi.advanceTimersByTimeAsync(7999);
		expect(calls).toHaveLength(2);
		await vi.advanceTimersByTimeAsync(1);
		expect(calls).toHaveLength(3);
		await calls[2].answer(200);
		at(47.4);
		await vi.advanceTimersByTimeAsync(2000);
		expect(calls).toHaveLength(4);
	});

	it('cancels the running request and stops asking when it is closed', async () => {
		const { unmount } = render(FuturePositionStats);
		unmount();
		expect(calls[0].signal?.aborted).toBe(true);
		at(47.4);
		await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
		expect(calls).toHaveLength(1);
	});

	it('cancels when the device is no longer followed, and asks again when it is', async () => {
		render(FuturePositionStats);
		followDevice.set(null as never);
		await tick();
		expect(calls[0].signal?.aborted).toBe(true);
		followDevice.set('a:1' as never);
		await tick();
		expect(calls).toHaveLength(2);
		await calls[1].answer(200);
		at(47.4);
		await vi.advanceTimersByTimeAsync(2000);
		expect(calls).toHaveLength(3);
	});

	it('follows the replay position', async () => {
		followDevice.set(null as never);
		const { rerender } = render(FuturePositionStats, {
			replayPos: { lat: 46, lon: 7, course: 10, speed: 50 }
		});
		expect(calls).toHaveLength(1);
		await calls[0].answer(200);
		await rerender({ replayPos: { lat: 46.1, lon: 7, course: 10, speed: 50 } });
		expect(calls).toHaveLength(2);
		expect(calls[1].url).toContain('lat=46.1');
	});
});
