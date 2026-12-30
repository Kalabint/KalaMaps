import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { levelStays, watchWheel, wheelRests, type WheelMap } from '$lib/utils/wheelLevel';

function wheelMap(zoom: number) {
	const on = new Map<string, Set<() => void>>();
	const state = { zoom, target: undefined as number | undefined };
	const map = {
		getZoom: () => state.zoom,
		get scrollZoom() {
			return { _targetZoom: state.target };
		},
		on: (type: string, f: () => void) => {
			(on.get(type) ?? on.set(type, new Set()).get(type)!).add(f);
		},
		off: (type: string, f: () => void) => on.get(type)?.delete(f)
	} as unknown as WheelMap;
	const fire = (type: string) => [...(on.get(type) ?? [])].forEach((f) => f());
	return {
		map,
		fire,
		to(z: number, target = state.target) {
			state.zoom = z;
			state.target = target;
			fire('move');
		},
		notch(target: number) {
			state.target = target;
			fire('wheel');
		},
		listeners: () => on.get('move')?.size ?? 0
	};
}

/** What the promise has settled with so far. */
function seen(p: Promise<boolean>) {
	const got: boolean[] = [];
	void p.then((v) => got.push(v));
	return got;
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('levelStays', () => {
	it('wants a tile at once without a wheel zoom', async () => {
		const w = wheelMap(12);
		expect(await levelStays(w.map)).toBe(true);
		expect(w.listeners()).toBe(0);
	});

	it('wants a single notch its level as soon as the zoom is in it', async () => {
		const w = wheelMap(12.4);
		watchWheel(w.map);
		w.notch(12.8);
		w.to(12.55);
		expect(await levelStays(w.map)).toBe(true);
	});

	it('drops a level the zoom passes through', async () => {
		const w = wheelMap(13);
		watchWheel(w.map);
		w.notch(15);
		const got = seen(levelStays(w.map));
		w.to(13.6);
		await vi.advanceTimersByTimeAsync(0);
		expect(got).toEqual([false]);
		expect(w.listeners()).toBe(0);
	});

	it('holds the level a turning wheel is in until it rests, without another move', async () => {
		const w = wheelMap(13);
		watchWheel(w.map);
		w.notch(13.1);
		await vi.advanceTimersByTimeAsync(60);
		w.notch(13.2);
		const got = seen(levelStays(w.map));
		await vi.advanceTimersByTimeAsync(100);
		expect(got).toEqual([]);
		await vi.advanceTimersByTimeAsync(100);
		expect(got).toEqual([true]);
		expect(w.listeners()).toBe(0);
	});

	it('gives up when the request is aborted', async () => {
		const w = wheelMap(13);
		watchWheel(w.map);
		w.notch(15);
		const stop = new AbortController();
		const got = seen(levelStays(w.map, stop.signal));
		stop.abort();
		await vi.advanceTimersByTimeAsync(0);
		expect(got).toEqual([false]);
		expect(w.listeners()).toBe(0);
	});
});

describe('wheelRests', () => {
	it('waits through the levels of a wheel zoom, for the one it comes to', async () => {
		const w = wheelMap(13);
		watchWheel(w.map);
		w.notch(15);
		const done = vi.fn();
		void wheelRests(w.map, new AbortController().signal).then(done);
		w.to(13.6);
		await vi.advanceTimersByTimeAsync(0);
		expect(done).not.toHaveBeenCalled();
		w.to(15, undefined);
		await vi.advanceTimersByTimeAsync(0);
		expect(done).toHaveBeenCalled();
		expect(w.listeners()).toBe(0);
	});

	it('rejects once the request is aborted', async () => {
		const w = wheelMap(13);
		w.notch(15);
		const stop = new AbortController();
		const got = expect(wheelRests(w.map, stop.signal)).rejects.toMatchObject({
			name: 'AbortError'
		});
		stop.abort();
		await got;
	});
});
