// Click-to-scrub on the deck.gl track path, shared by /trip-replay and
// /tripshare so the two copies never drift (one module, so both
// already have it). deck.gl's onClick hands back the picked
// feature object and the click coordinate — but a PathLayer segment is bare
// geometry with no link to WHICH fix it came from, so a click could not move
// the playhead at all. The fix is a back-reference: every segment carries
// `idx` = the index of its START fix (segment i spans positions[i]..[i+1]).
// buildTrackSegments stamps that idx; nearestEndpointIndex reads it back. The
// two MUST agree on the convention, which is exactly why they live together
// here rather than being re-derived on each page.
//
// The pick itself is widened to an 8 px disc in DeckGLOverlay (pickingRadius) —
// a 2-3 px PathLayer line otherwise needs pixel-perfect aim. That lives with
// the shared overlay, so both pages already inherit it; it is not this module's
// concern. This module is map-framework-pure: no deck.gl, no map — just the
// feature shape and the endpoint geometry, so it is unit-testable in isolation.

import type { TrackPoint } from './trackLod';

/** One clickable track segment: the two-point polyline deck.gl draws, plus
 *  `idx` — the back-reference to its start fix that nearestEndpointIndex
 *  resolves against — and `speed` for the turbo colouring. Pages extend this
 *  with their own per-segment fields (e.g. trip-replay's `isPast`). */
export interface TrackSegment {
	idx: number;
	path: number[][];
	speed: number;
}

/** Positions → one feature per gap between consecutive fixes; fewer than two
 *  fixes yields no segments. Each `idx` indexes the segment's START fix — the
 *  contract nearestEndpointIndex depends on. */
export function buildTrackSegments(positions: TrackPoint[]): TrackSegment[] {
	if (positions.length < 2) return [];
	return positions.slice(0, -1).map((p, i) => ({
		idx: i,
		path: [
			[p.lng, p.lat],
			[positions[i + 1].lng, positions[i + 1].lat]
		],
		speed: p.speed
	}));
}

/**
 * Resolve a click on segment `segIdx` to the index of the NEARER of its two
 * endpoint fixes, so the playhead snaps to a real fix instead of landing
 * mid-segment. Squared planar lng/lat distance: over one short segment it is
 * monotonic with true distance, so the nearest-of-two verdict is exact while
 * skipping the haversine cost. The comparison is strict (`dB < dA`), so a tie —
 * an exact midpoint, or a degenerate zero-length segment — snaps to the start
 * fix, matching the `target = a; if (dB < dA) target = b` both pages carried
 * before this extract. Returns null when `segIdx` has no fix (a stale click
 * after the track shrank underneath it).
 */
export function nearestEndpointIndex(
	positions: TrackPoint[],
	segIdx: number,
	coordinate: number[]
): number | null {
	const a = positions[segIdx];
	if (!a) return null;
	const b = positions[segIdx + 1];
	if (!b) return segIdx;
	const dA = (a.lng - coordinate[0]) ** 2 + (a.lat - coordinate[1]) ** 2;
	const dB = (b.lng - coordinate[0]) ** 2 + (b.lat - coordinate[1]) ** 2;
	return dB < dA ? segIdx + 1 : segIdx;
}
