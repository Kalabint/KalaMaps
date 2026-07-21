import { describe, it, expect } from 'vitest';
import { buildTrackSegments, nearestEndpointIndex } from '$lib/utils/follow/pathClick';
import { type TrackPoint } from '$lib/utils/follow/trackLod';

/**
 * Guards the click-to-scrub contract shared by /trip-replay and /tripshare:
 *  - buildTrackSegments stamps `idx` = the segment's START fix, and
 *  - nearestEndpointIndex resolves a click to the NEARER of the segment's two
 *    endpoint fixes, STRICTLY (a tie snaps to the start — the `target = a;
 *    if (dB < dA) target = b` behaviour both pages carried before the extract).
 * A drift between the two would silently seek to the wrong fix, so they are
 * pinned together here.
 */

// Fixes laid on the equator at 1°-lng steps, so planar distance is trivial to
// reason about; speed rises with the index so the passthrough is checked too.
const P = (i: number): TrackPoint => ({
	ts: i * 1000,
	lat: 0,
	lng: i,
	speed: i * 10,
	course: 0,
	alt: 0
});

describe('buildTrackSegments', () => {
	it('fewer than two fixes → no segments', () => {
		expect(buildTrackSegments([])).toEqual([]);
		expect(buildTrackSegments([P(0)])).toEqual([]);
	});

	it('one segment per gap, carrying idx + endpoints + speed', () => {
		const seg = buildTrackSegments([P(0), P(1), P(2)]);
		expect(seg).toHaveLength(2);
		expect(seg[0]).toEqual({
			idx: 0,
			path: [
				[0, 0],
				[1, 0]
			],
			speed: 0
		});
		expect(seg[1]).toEqual({
			idx: 1,
			path: [
				[1, 0],
				[2, 0]
			],
			speed: 10
		});
	});
});

describe('nearestEndpointIndex', () => {
	const pos = [P(0), P(1), P(2)]; // fixes at lng 0, 1, 2 on the equator

	// Decision table for a click on segment 0 (lng 0..1): coordinate → resolved index.
	const cases: [string, number[], number][] = [
		['near the start endpoint', [0.1, 0], 0],
		['near the end endpoint', [0.9, 0], 1],
		['well past the start', [-3, 0], 0],
		['well past the end', [4, 0], 1],
		['off to one side but still nearer the start', [0.2, 5], 0]
	];
	for (const [name, coord, expected] of cases) {
		it(`segment 0: ${name} → ${expected}`, () => {
			expect(nearestEndpointIndex(pos, 0, coord)).toBe(expected);
		});
	}

	it('an exact midpoint tie snaps to the start fix', () => {
		expect(nearestEndpointIndex(pos, 0, [0.5, 0])).toBe(0);
	});

	it('a segment index with no following fix → that index (nothing to compare)', () => {
		expect(nearestEndpointIndex(pos, 2, [99, 99])).toBe(2);
	});

	it('an out-of-range segment index → null (stale click after the track shrank)', () => {
		expect(nearestEndpointIndex(pos, 5, [0, 0])).toBeNull();
	});

	it('round-trips the buildTrackSegments idx contract', () => {
		// A click landing on a built segment near its end fix resolves to that fix.
		const seg = buildTrackSegments(pos);
		const s = seg[1]; // spans lng 1..2, idx 1
		const nearEnd = [s.path[1][0] - 0.01, s.path[1][1]];
		expect(nearestEndpointIndex(pos, s.idx, nearEnd)).toBe(s.idx + 1);
	});
});
