import { describe, it, expect } from 'vitest';
import {
	buildTrackSegments,
	nearestEndpointIndex,
	nearestTsIndex,
	clickedFixTs,
	headSegment,
	viewChordGate
} from '$lib/utils/follow/pathClick';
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

	describe('chord gate (maxSegLenDeg)', () => {
		// Fixes at lng 0, 1, 9, 10: the middle gap is an 8°-long chord.
		const pos = [P(0), P(1), P(9), P(10)];

		it('skips segments longer than the gate, keeping surviving idx intact', () => {
			const seg = buildTrackSegments(pos, 2);
			expect(seg.map((s) => s.idx)).toEqual([0, 2]); // chord idx 1 suppressed
			// The click contract survives suppression: idx still indexes positions.
			expect(nearestEndpointIndex(pos, seg[1].idx, [9.9, 0])).toBe(3);
		});

		it('default (no gate) draws everything', () => {
			expect(buildTrackSegments(pos)).toHaveLength(3);
		});

		it('a segment exactly at the gate length is kept (strictly-longer skips)', () => {
			expect(buildTrackSegments([P(0), P(1)], 1)).toHaveLength(1);
		});

		it('lat spans count too, not just lng', () => {
			const vertical = [P(0), { ...P(0), ts: 1000, lat: 5 }];
			expect(buildTrackSegments(vertical, 2)).toHaveLength(0);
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

describe('nearestTsIndex', () => {
	const list = [{ ts: 100 }, { ts: 200 }, { ts: 400 }];

	it('is -1 for an empty list', () => {
		expect(nearestTsIndex([], 100)).toBe(-1);
	});

	it('clamps a time before the first or after the last fix', () => {
		expect(nearestTsIndex(list, 0)).toBe(0);
		expect(nearestTsIndex(list, 999)).toBe(2);
	});

	it('picks the closer neighbour between two fixes', () => {
		expect(nearestTsIndex(list, 200)).toBe(1);
		expect(nearestTsIndex(list, 290)).toBe(1);
		expect(nearestTsIndex(list, 310)).toBe(2);
	});

	it('takes the earlier fix on a tie', () => {
		expect(nearestTsIndex(list, 300)).toBe(1);
	});
});

describe('clickedFixTs', () => {
	const fixes = [0, 1].map((i) => ({ ts: 100 + i, lat: 0, lng: i, speed: 0, course: 0, alt: 0 }));
	const click = { feature: { idx: 0 }, coordinate: [0.9, 0], layer: { id: 'track' } };

	it('gives the time of the nearer end of the clicked segment', () => {
		expect(clickedFixTs(fixes, click, ['trail', 'track'])).toBe(101);
	});

	it('ignores other layers and a segment the track no longer has', () => {
		expect(clickedFixTs(fixes, click, ['trail'])).toBeNull();
		expect(clickedFixTs(fixes, { ...click, feature: { idx: 7 } }, ['track'])).toBeNull();
		expect(clickedFixTs(fixes, { layer: { id: 'track' } }, ['track'])).toBeNull();
	});
});

describe('viewChordGate', () => {
	const view = { west: 0, south: 0, east: 3, north: 4 };

	it('is twice the diagonal, and holds through a pan', () => {
		expect(viewChordGate(Infinity, view)).toBe(10);
		expect(viewChordGate(9, view)).toBe(9);
		expect(viewChordGate(20, view)).toBe(10);
	});
});

describe('headSegment', () => {
	const fixes = [P(0), P(1), P(2)];

	it('runs from the segment start to the marker, coloured and picked as that segment', () => {
		expect(headSegment(fixes, 1, { lat: 0, lng: 1.4 })).toEqual([
			{
				idx: 1,
				path: [
					[1, 0],
					[1.4, 0]
				],
				speed: 10
			}
		]);
	});

	it('is nothing on the fix itself, past the last fix and without a marker', () => {
		expect(headSegment(fixes, 1, { lat: 0, lng: 1 })).toEqual([]);
		expect(headSegment(fixes, 2, { lat: 0, lng: 2 })).toEqual([]);
		expect(headSegment(fixes, 0, null)).toEqual([]);
	});
});
