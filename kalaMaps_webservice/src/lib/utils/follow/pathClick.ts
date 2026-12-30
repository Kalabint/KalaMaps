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

import type { Rect, TrackPoint } from './trackLod';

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
 *  contract nearestEndpointIndex depends on.
 *
 *  `maxSegLenDeg` is the chord gate: a segment longer than this (raw planar
 *  degrees) is skipped. A coarse-LOD chord whose endpoints are far off-screen
 *  (a 72 km — or 1500 km — straight line through a 6 km viewport) is a lie at
 *  that zoom: when a viewport patch covers the view, the true in-view geometry
 *  was already returned and drawn, so what the chord claims is elsewhere.
 *  Pages pass a multiple of the viewport diagonal, refreshed on camera settle;
 *  raw-degree lengths are fine because the gate separates ~10× scales, not
 *  edges. Skipping (not splitting) preserves every surviving segment's `idx`,
 *  so click-to-scrub resolves unchanged; a suppressed chord is simply not a
 *  click target — which is the point. */
export function buildTrackSegments(
	positions: TrackPoint[],
	maxSegLenDeg = Infinity
): TrackSegment[] {
	if (positions.length < 2) return [];
	const out: TrackSegment[] = [];
	for (let i = 0; i < positions.length - 1; i++) {
		if (!chordGated(positions[i], positions[i + 1], maxSegLenDeg))
			out.push(trackSegment(positions, i));
	}
	return out;
}

/** True when the chord gate drops the segment p→q. */
export function chordGated(p: TrackPoint, q: TrackPoint, maxSegLenDeg: number): boolean {
	const dLng = q.lng - p.lng;
	const dLat = q.lat - p.lat;
	return dLng * dLng + dLat * dLat > maxSegLenDeg * maxSegLenDeg;
}

/** Segment positions[i]..positions[i + 1]. */
export function trackSegment(positions: TrackPoint[], i: number): TrackSegment {
	const p = positions[i];
	const q = positions[i + 1];
	return {
		idx: i,
		path: [
			[p.lng, p.lat],
			[q.lng, q.lat]
		],
		speed: p.speed
	};
}

/** Segment i as far as `at`, a place on it; none where nothing of it is behind. */
export function headSegment(
	positions: TrackPoint[],
	i: number,
	at: { lat: number; lng: number } | null
): TrackSegment[] {
	const p = positions[i];
	if (!at || !p || (at.lat === p.lat && at.lng === p.lng)) return [];
	// Past the newest fix, run on from it, the piece looks as the last one does.
	if (!positions[i + 1] && i === 0) return [];
	const { path, ...rest } = trackSegment(positions, positions[i + 1] ? i : i - 1);
	return [{ ...rest, path: [positions[i + 1] ? path[0] : path[1], [at.lng, at.lat]] }];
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

/** The time of the fix a click on one of the line `layers` stands for (DeckGLOverlay's
 *  featureClick detail); null for a click on anything else. */
export function clickedFixTs(
	positions: TrackPoint[],
	detail: { feature?: { idx?: number }; coordinate?: number[]; layer?: { id?: string } },
	layers: string[]
): number | null {
	const { feature, coordinate, layer } = detail;
	if (!layers.includes(layer?.id ?? '') || feature?.idx === undefined || !coordinate) return null;
	const i = nearestEndpointIndex(positions, feature.idx, coordinate);
	return i === null ? null : positions[i].ts;
}

/** The chord gate (see buildTrackSegments) for what the map shows: twice the view's
 *  diagonal. `gate` stays unless that differs by more than 15 % (a zoom, not a pan):
 *  a changed gate rebuilds and re-tessellates the whole line. */
export function viewChordGate(gate: number, view: Rect): number {
	const diag = 2 * Math.hypot(view.east - view.west, view.north - view.south);
	return !Number.isFinite(gate) || Math.abs(diag - gate) > gate * 0.15 ? diag : gate;
}

/** Index of the fix in `list` (ascending by ts) nearest in time to `ts`, the
 *  earlier one on a tie; -1 for an empty list. */
export function nearestTsIndex(list: readonly { ts: number }[], ts: number): number {
	if (list.length === 0) return -1;
	let lo = 0;
	let hi = list.length - 1;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (list[mid].ts < ts) lo = mid + 1;
		else hi = mid;
	}
	// `lo` is the first fix >= ts; pick whichever of lo / lo-1 is closer in time.
	return lo > 0 && Math.abs(list[lo - 1].ts - ts) <= Math.abs(list[lo].ts - ts) ? lo - 1 : lo;
}

/**
 * Distance, in screen px, from a click to the nearest of `segments`. `px` is how
 * many degrees one screen px spans at the click (lng and lat, read off the map),
 * so the planar distance is taken in px space. A CPU hit test for a page that
 * must not make its lines pickable (a pickable deck layer brings the per-frame
 * picking pass with it): it costs a scan of the segments on a click, nothing
 * while the map moves. Infinity for no segments.
 */
export function nearestSegmentPx(
	segments: readonly TrackSegment[],
	at: { lng: number; lat: number },
	px: { lng: number; lat: number }
): number {
	let best = Infinity;
	for (const { path } of segments) {
		const ax = (path[0][0] - at.lng) / px.lng;
		const ay = (path[0][1] - at.lat) / px.lat;
		const bx = (path[1][0] - at.lng) / px.lng;
		const by = (path[1][1] - at.lat) / px.lat;
		const dx = bx - ax;
		const dy = by - ay;
		const len2 = dx * dx + dy * dy;
		// The click is the origin: the foot of its perpendicular, clamped to the segment.
		const t = len2 > 0 ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / len2)) : 0;
		const d = Math.hypot(ax + t * dx, ay + t * dy);
		if (d < best) best = d;
	}
	return best;
}
