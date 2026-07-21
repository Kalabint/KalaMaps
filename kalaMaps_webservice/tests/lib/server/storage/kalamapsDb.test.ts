import { describe, it, expect } from 'vitest';
import { downsampleTail, type LodTrackPoint } from '$lib/server/storage/kalamapsDb';

/**
 * downsampleTail is the single thinning rule applied to queryLiveTail's merged
 * two-leg live edge (Leg A pruned beads + Leg B raw). The two legs themselves
 * are SQL against km_pruned/km_positions and need a DB harness (out of scope
 * here — no DB test harness), so this pins the one piece of pure logic: the
 * even-stride downsample that must always preserve the LAST row (the live edge).
 */

const P = (ts: number): LodTrackPoint => ({ ts, lat: 60, lng: 13, speed: 0, course: 0, alt: 0 });
const seq = (n: number): LodTrackPoint[] => Array.from({ length: n }, (_, i) => P(i));
const tsOf = (rows: LodTrackPoint[]) => rows.map((r) => r.ts);

describe('downsampleTail', () => {
	it('returns the SAME array (no copy) when at or under the cap', () => {
		const under = seq(2);
		const at = seq(3);
		expect(downsampleTail(under, 3)).toBe(under);
		expect(downsampleTail(at, 3)).toBe(at);
		const empty: LodTrackPoint[] = [];
		expect(downsampleTail(empty, 3)).toBe(empty);
	});

	it('strides evenly and appends the last row when it is off the stride', () => {
		// 6 rows, cap 3 → stride ceil(6/3)=2 → picks 0,2,4; last (5) is off-stride
		// so it is appended → the live edge survives.
		expect(tsOf(downsampleTail(seq(6), 3))).toEqual([0, 2, 4, 5]);
		// 4 rows, cap 3 → stride 2 → picks 0,2; appends 3.
		expect(tsOf(downsampleTail(seq(4), 3))).toEqual([0, 2, 3]);
	});

	it('does not duplicate the last row when the stride already lands on it', () => {
		// 5 rows, cap 3 → stride 2 → picks 0,2,4; 4 IS the last, so no double-push.
		expect(tsOf(downsampleTail(seq(5), 3))).toEqual([0, 2, 4]);
	});

	it('always keeps the very last row regardless of cap', () => {
		const rows = seq(10000);
		const out = downsampleTail(rows, 1000);
		expect(out.length).toBeLessThanOrEqual(1000 + 1);
		expect(out[out.length - 1].ts).toBe(9999);
		expect(out[0].ts).toBe(0);
	});
});
