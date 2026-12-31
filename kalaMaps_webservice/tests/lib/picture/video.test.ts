import { describe, it, expect, vi, afterEach } from 'vitest';
import { countUp, GROW_S, reachedAt, timelineOf, VIDEO_S } from '$lib/picture/timeline';
import { containerOf, recordVideo, videoType } from '$lib/picture/record';
import { splitRuns, type PicturePoint } from '$lib/picture/track';
import { reviewFilm } from '$lib/picture/reviewFilm';
import { buildReview } from '$lib/picture/model';
import { boundsOf, type Way } from '$lib/picture/reviewTrack';
import { countingFigure, type Ink } from '$lib/picture/draw';
import type { ReviewData } from '$lib/shared/review';
import { north } from './fixes';

vi.mock('$lib/picture/draw', async (original) => {
	const actual = await original<typeof import('$lib/picture/draw')>();
	return { ...actual, countingFigure: vi.fn(actual.countingFigure) };
});

const end = (p: PicturePoint[]) => ({ ts: p[p.length - 1].ts, lat: p[p.length - 1].lat });
/** Fixes heading on from the end of `p`, `after` seconds later. */
const then = (p: PicturePoint[], after: number, n: number, stepM: number, speed: number) =>
	north(n, stepM, { speed, stepS: 5, t: end(p).ts + after * 1000, lat: end(p).lat });

const timeline = (p: PicturePoint[]) => timelineOf(splitRuns(p));
/** Seconds of video during which the way does not move on. */
function standing(tl: ReturnType<typeof timeline>): number {
	let s = 0;
	for (let t = 0; t < GROW_S; t += 0.01) {
		if (reachedAt(tl, t)!.way === reachedAt(tl, t + 0.01)!.way) s += 0.01;
	}
	return s;
}

describe('timelineOf', () => {
	it('runs by the time driven: the fast stretch moves fast', () => {
		// The same time at 36 and at 108 km/h: a quarter of the way at half time.
		const slow = north(61, 50, { speed: 36 });
		const tl = timeline([...slow, ...then(slow, 5, 60, 150, 108)]);
		expect(reachedAt(tl, 0)).toMatchObject({ way: 0, share: 0 });
		const half = reachedAt(tl, GROW_S / 2)!;
		expect(half.share).toBeGreaterThan(0.23);
		expect(half.share).toBeLessThan(0.28);
		expect(reachedAt(tl, 2)!.kmh).toBeCloseTo(36);
		expect(reachedAt(tl, 8)!.kmh).toBeCloseTo(108);
		expect(reachedAt(tl, GROW_S)!.share).toBe(1);
		expect(reachedAt(tl, VIDEO_S)!.share).toBe(1);
	});

	it('cuts a long stand to a beat, at which the speed reads 0', () => {
		const a = north(30, 100);
		const stand = north(120, 0, { speed: 0, t: end(a).ts + 5000, lat: end(a).lat });
		const tl = timeline([...a, ...stand, ...then(stand, 5, 30, 100, 72)]);
		// Ten minutes of a fifteen minute drive: without the cut, most of the video.
		expect(standing(tl)).toBeGreaterThan(0.25);
		expect(standing(tl)).toBeLessThan(0.4);
		expect(reachedAt(tl, GROW_S / 2)!.kmh).toBe(0);
	});

	it('cuts a silence to a beat too, without a speed for it', () => {
		const a = north(30, 100);
		// An hour without a fix, 20 km on.
		const b = north(30, 100, { t: end(a).ts + 3_600_000, lat: end(a).lat + 0.18 });
		const tl = timeline([...a, ...b]);
		const unknown: number[] = [];
		for (let t = 0; t < GROW_S; t += 0.01) if (reachedAt(tl, t)!.kmh === null) unknown.push(t);
		expect(unknown.length * 0.01).toBeGreaterThan(0.25);
		expect(unknown.length * 0.01).toBeLessThan(0.4);
		expect(reachedAt(tl, GROW_S / 2)!.kmh).toBeNull();
	});

	it('keeps the stands short together, however many there are', () => {
		let p = north(5, 100);
		for (let i = 0; i < 40; i++) {
			const stand = north(20, 0, { speed: 0, t: end(p).ts + 5000, lat: end(p).lat });
			p = [...p, ...stand, ...then(stand, 5, 5, 100, 72)];
		}
		expect(standing(timeline(p))).toBeLessThan(2.7);
	});

	it('opens and closes on movement, not on a stand', () => {
		const wait = north(60, 0, { speed: 0 });
		const drive = then(wait, 5, 30, 100, 72);
		const after = north(60, 0, { speed: 0, t: end(drive).ts + 5000, lat: end(drive).lat });
		const tl = timeline([...wait, ...drive, ...after]);
		expect(reachedAt(tl, 0.1)!.way).toBeGreaterThan(0);
		expect(reachedAt(tl, GROW_S - 0.1)!.way).toBeLessThan(tl.to);
	});

	it('has nothing to reach with one fix or none', () => {
		expect(reachedAt(timeline(north(1, 100)), 3)).toBeNull();
		expect(reachedAt(timeline([]), 3)).toBeNull();
	});

});

describe('countUp', () => {
	it('counts with the final figure’s decimals', () => {
		expect(countUp('12.3', 0)).toBe('0.0');
		expect(countUp('12.3', 0.5)).toBe('6.2');
		expect(countUp('850', 0.5)).toBe('425');
		expect(countUp('12.3', 1)).toBe('12.3');
	});
});

describe('videoType', () => {
	const only = (...some: string[]) => (t: string) => some.some((s) => t.startsWith(s));

	it('takes H.264 in MP4 where it can be recorded, else WebM, else nothing', () => {
		const mp4 = videoType(only('video/mp4;codecs=avc1', 'video/webm'))!;
		expect(containerOf(mp4)).toEqual({ type: 'video/mp4', extension: 'mp4' });
		const webm = videoType(only('video/webm'))!;
		expect(containerOf(webm)).toEqual({ type: 'video/webm', extension: 'webm' });
		// MP4 with some other codec is what messengers do not take.
		expect(videoType(only('video/mp4;codecs=vp9'))).toBeNull();
		expect(videoType(() => false)).toBeNull();
	});
});

describe('recordVideo', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('holds still through a stall and finishes, the drive not jumping ahead', async () => {
		let tick: (time: number) => void = () => {};
		vi.stubGlobal('requestAnimationFrame', (f: typeof tick) => ((tick = f), 1));
		vi.stubGlobal('cancelAnimationFrame', () => {});
		vi.stubGlobal(
			'MediaRecorder',
			class {
				state = 'recording';
				ondataavailable = (_: { data: Blob }) => {};
				onstop = () => {};
				start() {}
				stop() {
					this.state = 'inactive';
					this.ondataavailable({ data: new Blob(['frames']) });
					this.onstop();
				}
			}
		);
		const canvas = { captureStream: () => ({ getTracks: () => [] }) };
		const seen: number[] = [];
		const done = recordVideo(
			canvas as unknown as HTMLCanvasElement,
			(s) => seen.push(s),
			'video/webm',
			new AbortController().signal,
			() => {}
		);
		let time = 1000;
		tick(time);
		tick((time += 50));
		tick((time += 5000));
		expect(seen).toEqual([0, 0.05, 0.15]);
		for (let i = 0; i < 150; i++) tick((time += 100));
		expect((await done)?.size).toBeGreaterThan(0);
	});
});

describe('reviewFilm', () => {
	afterEach(() => vi.restoreAllMocks());

	/** A context that takes any call and notes what matters here. */
	function canvases() {
		const calls: string[] = [];
		const context = () =>
			new Proxy({} as Record<string, unknown>, {
				get: (own, key: string) =>
					own[key] ??
					(key === 'measureText'
						? () => ({ width: 10 })
						: key.startsWith('create')
							? () => ({ addColorStop: () => {} })
							: () => calls.push(key)),
				set: (own, key: string, value) => {
					if (value === 'destination-over') calls.push('settle');
					if (key !== 'canvas') own[key] = value;
					return true;
				}
			});
		vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
			this: HTMLCanvasElement
		) {
			return Object.assign(context(), { canvas: this }) as never;
		} as never);
		return { calls, out: context() as unknown as CanvasRenderingContext2D };
	}

	const way: Way = [
		[8, 47],
		[8.02, 47.01],
		[8.05, 47.01]
	];
	function film(to: string, days: number, ways: Way[], driven = [4000]) {
		const distanceM = driven.reduce((a, b) => a + b, 0);
		const data = {
			period: '2026-11-01/2026-11-30',
			from: '2026-11-01',
			to,
			today: '2026-11-01',
			running: days === 1,
			figures: { distanceM, drives: distanceM ? 1 : 0, drivingS: 600, daysDriven: 1 },
			days: driven.map((d, i) => [`2026-11-0${i + 1}`, d, null])
		} as unknown as ReviewData;
		const review = {
			data,
			ways,
			starts: ways.map(() => Date.parse('2026-11-01T12:00:00') / 1000),
			bounds: boundsOf(ways),
			cell: 120
		};
		const m = buildReview(review, {
			format: 'story',
			ground: 'night',
			map: false,
			deviceName: false,
			placeNames: false
		});
		const ink = { web: ['a', 'b', 'c', 'd'] } as unknown as Ink;
		return reviewFilm(m, review, false, ink, 'sans', null, null);
	}

	it.each([
		['one day', 1, [way]],
		['no way to draw', 30, [] as Way[]],
		['one day and no way to draw', 1, [] as Way[]]
	])('plays a period of %s to its end', (_, days, ways) => {
		const { out } = canvases();
		const paint = film('2026-11-30', days, ways);
		for (const s of [0, 4, GROW_S - 0.01, GROW_S, VIDEO_S, 1]) expect(() => paint(out, s)).not.toThrow();
	});

	it('counts with the picture’s own decimals, up to its figure', () => {
		const { out } = canvases();
		const paint = film('2026-11-03', 3, [way], [30_000, 12_300]);
		vi.mocked(countingFigure).mockClear();
		for (const s of [0, 3, GROW_S - 1e-6]) paint(out, s);
		const counted = vi.mocked(countingFigure).mock.calls.map((c) => c[4]);
		expect(counted[0]).toBe('0.0');
		expect(counted[1]).toMatch(/^\d+\.\d$/);
		expect(counted[2]).toBe('42.3');
	});

	it('plays a period without a figure to count', () => {
		const { out } = canvases();
		const paint = film('2026-11-03', 3, [way], []);
		expect(() => paint(out, 4)).not.toThrow();
	});

	it('settles each done day once, and again after starting over', () => {
		const { calls, out } = canvases();
		const paint = film('2026-11-03', 3, [way]);
		const settled = () => calls.filter((c) => c === 'settle').length;
		paint(out, 0);
		expect(settled()).toBe(0);
		paint(out, GROW_S - 0.01);
		paint(out, GROW_S - 0.01);
		expect(settled()).toBe(2);
		paint(out, 0);
		expect(calls).toContain('clearRect');
		paint(out, GROW_S - 0.01);
		expect(settled()).toBe(4);
	});
});
