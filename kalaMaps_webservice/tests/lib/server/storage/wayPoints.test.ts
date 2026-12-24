import { describe, it, expect } from 'vitest';
import { addWayPoints, WAY_TOLERANCE_M } from '$lib/server/storage/wayPoints';
import type { LodTrackPoint } from '$lib/server/storage/kalamapsDb';

const P = (s: number, speed: number, lat = 60): LodTrackPoint => ({
	ts: s * 1000,
	lat,
	lng: 13,
	speed,
	course: 0,
	alt: 0
});

/** One point a second at the speeds given (km/h). */
const track = (speeds: number[]) => speeds.map((v, s) => P(s, v));
const times = <T>(n: number, v: T): T[] => Array<T>(n).fill(v);
/** The level's points of a track: here its two ends. */
const ends = (all: LodTrackPoint[]) => [all[0], all[all.length - 1]];

/** Largest distance in metres, over all points, between the way driven and an even
 *  pace between the neighbouring points of `out`. */
function worstGap(all: LodTrackPoint[], out: LodTrackPoint[]): number {
	const way = [0];
	for (let i = 1; i < all.length; i++) {
		const metresPerSecond = (all[i - 1].speed + all[i].speed) / 2 / 3.6;
		way.push(way[i - 1] + (metresPerSecond * (all[i].ts - all[i - 1].ts)) / 1000);
	}
	const at = new Map(all.map((p, i) => [p.ts, i]));
	let worst = 0;
	for (let k = 1; k < out.length; k++) {
		const lo = at.get(out[k - 1].ts)!;
		const hi = at.get(out[k].ts)!;
		for (let i = lo + 1; i < hi; i++) {
			const share = (all[i].ts - all[lo].ts) / (all[hi].ts - all[lo].ts);
			worst = Math.max(worst, Math.abs(way[i] - way[lo] - share * (way[hi] - way[lo])));
		}
	}
	return worst;
}

describe('addWayPoints', () => {
	it('adds nothing on a drive at even speed', () => {
		const all = track(times(60, 50));
		expect(addWayPoints(ends(all), all.slice(1, -1), 1000)).toEqual(ends(all));
	});

	it('keeps the start and the end of a stand', () => {
		const all = track([...times(30, 36), ...times(60, 0), ...times(30, 36)]);
		const out = addWayPoints(ends(all), all.slice(1, -1), 1000);
		expect(worstGap(all, out)).toBeLessThanOrEqual(WAY_TOLERANCE_M);
		const standing = out.filter((p) => p.speed === 0).map((p) => p.ts);
		expect(standing).toContain(30_000);
		expect(standing).toContain(89_000);
	});

	it('follows braking and accelerating without a stop', () => {
		const braking = Array.from({ length: 30 }, (_, i) => 80 - 2 * i);
		const all = track([...times(30, 80), ...braking, ...braking.toReversed(), ...times(30, 80)]);
		const out = addWayPoints(ends(all), all.slice(1, -1), 1000);
		expect(out.length).toBeGreaterThan(2);
		expect(out.length).toBeLessThan(all.length);
		expect(worstGap(all, out)).toBeLessThanOrEqual(WAY_TOLERANCE_M);
	});

	it('adds nothing for a standing car whose place wanders', () => {
		const all = Array.from({ length: 60 }, (_, s) => P(s, 0, 60 + (s % 7) * 0.001));
		expect(addWayPoints(ends(all), all.slice(1, -1), 1000)).toEqual(ends(all));
	});

	it('returns the same array with no rest or a single kept point', () => {
		const kept = [P(0, 10), P(60, 10)];
		expect(addWayPoints(kept, [], 1000)).toBe(kept);
		const one = [P(0, 10)];
		expect(addWayPoints(one, [P(1, 0)], 1000)).toBe(one);
	});

	it('takes a ts present in both once, the kept one', () => {
		const all = track([...times(30, 36), ...times(60, 0), ...times(30, 36)]);
		const kept = ends(all);
		const twins = all.map((p) => ({ ...p }));
		const out = addWayPoints(kept, twins, 1000);
		expect(new Set(out.map((p) => p.ts)).size).toBe(out.length);
		expect(out[0]).toBe(kept[0]);
		expect(out[out.length - 1]).toBe(kept[1]);
	});

	it('raises the tolerance until the result fits the cap, keeping every kept point', () => {
		const all = track(Array.from({ length: 600 }, (_, s) => (s % 40 < 20 ? 50 : 0)));
		const kept = all.filter((_, i) => i % 100 === 0 || i === all.length - 1);
		expect(addWayPoints(kept, all, 1000).length).toBeGreaterThan(20);
		const out = addWayPoints(kept, all, 20);
		expect(out.length).toBeLessThanOrEqual(20);
		expect(out).toEqual(expect.arrayContaining(kept));
	});

	it('handles 50,000 points', () => {
		const all = track(Array.from({ length: 50_000 }, (_, s) => (s % 120 < 60 ? 50 : 0)));
		const out = addWayPoints(ends(all), all.slice(1, -1), 10_000);
		expect(out.length).toBeGreaterThan(2);
		expect(out.length).toBeLessThanOrEqual(10_000);
	});
});
