import { describe, it, expect } from 'vitest';
import {
	downsampleTail,
	projectTraccarTail,
	reachesLiveEdge,
	rawTailFrom,
	LIVE_EDGE_GATE_MS,
	type LodTrackPoint
} from '$lib/server/storage/kalamapsDb';
import type { TraccarPosition } from '$lib/shared/relayDb';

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

/**
 * projectTraccarTail is the pure Traccar→LodTrackPoint rule for the /tripshare
 * Leg C prefill: raw Traccar /positions rows (speed in KNOTS, some fields
 * omitted) → the client point shape, keeping only fixes newer than the last
 * point already in the response. The upstream fetch + short-TTL cache around it
 * are impure (network) and untested here; this pins the projection/filter.
 */
const iso = (ts: number) => new Date(ts).toISOString();
// A raw Traccar row with the fields the projection reads; overrides for the case.
const T = (over: Partial<TraccarPosition> & { fixTime: string }): TraccarPosition => ({
	deviceId: 7,
	latitude: 60,
	longitude: 13,
	...over
});

describe('projectTraccarTail', () => {
	it('converts Traccar knots to km/h (*1.852)', () => {
		const out = projectTraccarTail([T({ fixTime: iso(2000), speed: 10 })], 1000);
		expect(out).toHaveLength(1);
		expect(out[0].speed).toBeCloseTo(18.52, 5);
	});

	it('defaults missing speed/course/altitude to 0 but still projects lat/lng/ts', () => {
		const out = projectTraccarTail([T({ fixTime: iso(2000) })], 1000);
		expect(out[0]).toMatchObject({ ts: 2000, lat: 60, lng: 13, speed: 0, course: 0, alt: 0 });
	});

	it('keeps ONLY fixes strictly newer than afterTs (drops == and <)', () => {
		const raw = [
			T({ fixTime: iso(500) }), // < afterTs → drop
			T({ fixTime: iso(1000) }), // == afterTs → drop (already in the tail)
			T({ fixTime: iso(1500) }) // > afterTs → keep
		];
		expect(projectTraccarTail(raw, 1000).map((p) => p.ts)).toEqual([1500]);
	});

	it('returns the survivors in ascending ts order regardless of input order', () => {
		const raw = [T({ fixTime: iso(3000) }), T({ fixTime: iso(1500) }), T({ fixTime: iso(2500) })];
		expect(projectTraccarTail(raw, 1000).map((p) => p.ts)).toEqual([1500, 2500, 3000]);
	});

	it('drops rows with an absent/invalid fixTime (NaN ts fails the > afterTs test)', () => {
		const raw = [
			T({ fixTime: 'not-a-date' }),
			{ deviceId: 7, latitude: 60, longitude: 13 } as unknown as TraccarPosition, // no fixTime
			T({ fixTime: iso(2000) })
		];
		expect(projectTraccarTail(raw, 1000).map((p) => p.ts)).toEqual([2000]);
	});

	it('preserves course and altitude when present', () => {
		const out = projectTraccarTail([T({ fixTime: iso(2000), course: 123, altitude: 456 })], 1000);
		expect(out[0]).toMatchObject({ course: 123, alt: 456 });
	});
});

/**
 * reachesLiveEdge is the single "does this window reach now?" gate SHARED by both
 * live-edge consumers — /tripshare (AND-ed with viewTo === null) and /trip-replay
 * (used directly). It decides whether queryLiveTail + the Leg C prefill get
 * appended. The LIVE_EDGE_GATE_MS grace absorbs client/server skew and a
 * `to = new Date()` that serialized a moment before the query runs, so a `to`
 * a hair behind wall-clock now still counts as live. Decision table, now = 10_000.
 */
describe('reachesLiveEdge', () => {
	const now = 10_000;
	const gate = LIVE_EDGE_GATE_MS;

	it('exports the 60 s gate the tripshare/trip-replay live edge has always used', () => {
		expect(LIVE_EDGE_GATE_MS).toBe(60_000);
	});

	it('to at or after now reaches the live edge', () => {
		expect(reachesLiveEdge(now, now)).toBe(true); // exactly now
		expect(reachesLiveEdge(now + 5_000, now)).toBe(true); // future to (clock skew)
	});

	it('to inside the grace window (now - gate, now) reaches', () => {
		expect(reachesLiveEdge(now - 1, now)).toBe(true);
		expect(reachesLiveEdge(now - gate / 2, now)).toBe(true);
	});

	it('to exactly at the grace boundary (now - gate) still reaches (inclusive >=)', () => {
		expect(reachesLiveEdge(now - gate, now)).toBe(true);
	});

	it('to one ms past the grace boundary does NOT reach', () => {
		expect(reachesLiveEdge(now - gate - 1, now)).toBe(false);
	});

	it('a plainly historical to does not reach', () => {
		expect(reachesLiveEdge(now - 6 * 60 * 60 * 1000, now)).toBe(false);
	});
});

describe('rawTailFrom', () => {
	const to = 100 * 3_600_000;

	it('never starts before the point the tail is asked from', () => {
		// a pruned front older than a share's window must not pull in earlier fixes
		expect(rawTailFrom(to - 1000, to - 5000, to)).toBe(to - 1000);
		expect(rawTailFrom(to - 1000, null, to)).toBe(to - 1000);
	});

	it('starts at the pruned front, at most six hours back', () => {
		expect(rawTailFrom(0, to - 5000, to)).toBe(to - 5000);
		expect(rawTailFrom(0, null, to)).toBe(to - 6 * 3_600_000);
	});
});
