import { describe, it, expect } from 'vitest';
import { countUp, GROW_S, reachedAt, timelineOf, VIDEO_S } from '$lib/picture/timeline';
import { containerOf, videoType } from '$lib/picture/record';
import { drawnRuns, trimLength, type PicturePoint } from '$lib/picture/track';
import { north } from './fixes';

const end = (p: PicturePoint[]) => ({ ts: p[p.length - 1].ts, lat: p[p.length - 1].lat });
/** Fixes heading on from the end of `p`, `after` seconds later. */
const then = (p: PicturePoint[], after: number, n: number, stepM: number, speed: number) =>
	north(n, stepM, { speed, stepS: 5, t: end(p).ts + after * 1000, lat: end(p).lat });

const timeline = (p: PicturePoint[], hidden = false) => timelineOf(drawnRuns(p, hidden));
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

	it('gives no time and no way to the hidden ends', () => {
		// A slow start and end, all of it within what is cut.
		const a = north(25, 10, { speed: 7 });
		const b = then(a, 5, 100, 100, 72);
		const c = then(b, 5, 25, 10, 7);
		const p = [...a, ...b, ...c];
		const whole = timeline(p);
		const hidden = timeline(p, true);
		const cut = trimLength(whole.to);
		expect(hidden.from).toBeCloseTo(cut);
		expect(hidden.to).toBeCloseTo(whole.to - cut);
		expect(reachedAt(hidden, 0)!.way).toBeCloseTo(cut);
		expect(reachedAt(hidden, 0)!.share).toBeCloseTo(0);
		expect(reachedAt(hidden, 0)!.kmh).toBeCloseTo(72);
		expect(reachedAt(hidden, GROW_S)!.way).toBeCloseTo(whole.to - cut);
		// The slow stretches take a good part of the whole video and none of the hidden one.
		expect(reachedAt(whole, 1)!.kmh).toBeCloseTo(7);
		expect(reachedAt(hidden, 0.5)!.kmh).toBeCloseTo(72);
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
