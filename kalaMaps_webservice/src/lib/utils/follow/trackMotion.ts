// Where the playback icon and its camera are on a recorded track.
//
// Recorded places often do not fit their time stamps, so running from place to place by
// time makes the icon's speed jump while the dial stays smooth. The icon instead runs
// along the recorded line: its distance is the integral of the reported speed plus a
// correction, the difference between the line's own length and that integral smoothed
// over SMOOTH_MS each way. It keeps the dial's pace and still arrives where the car was.
//
// No map, no stores: a pure function of (track, time). Only the fixes around the asked
// time are read, so a long track that is replaced often costs nothing.

import { bearingBetween, interpolateFix, type FollowSample } from './followEngine';
import type { TrackPoint } from './trackLod';

/** Half width of the triangular window that spreads the correction. */
export const SMOOTH_MS = 6_000;
/** Fixes further apart than this are joined straight in time. */
export const GAP_MS = 8_000;

/** Records this close count as one: their two places would add line that was not driven. */
const TWIN_MS = 500;
/** A piece of line longer than twice the reported way plus this is not explained by the
 *  speeds, and is run straight in time. Well above the scatter of recorded places. */
const SLACK_M = 30;

const STEP_MS = 500; // spacing of the computed distances
const HALF = SMOOTH_MS / STEP_MS;
/** How far ahead a later, smaller distance holds the icon back, so it never reverses. */
const AHEAD = 2 * HALF;
const BLOCK_MS = 32_000; // stretch of time one cache covers
const PAD_MS = 30_000; // fixes read beyond it, more than the window and AHEAD reach

interface Node {
	t: number;
	lat: number;
	lng: number;
	s: number; // metres of line from the first node
	v: number; // km/h
	way: number; // metres of reported speed from the first node
	i: number; // the last record it stands for
}

interface Block {
	points: readonly TrackPoint[];
	length: number;
	from: number; // ms
	nodes: Node[];
	straight: boolean[]; // per segment
	first: number[]; // per segment, first and last node of its paced stretch
	last: number[];
	at: Map<number, number>; // grid step -> unconstrained distance
}

let cache: Block | null = null;

/** Largest i with value(i) <= x among 0 .. n - 2; 0 if x is below all. */
function floorOf(n: number, value: (i: number) => number, x: number): number {
	let lo = 0,
		hi = n - 1;
	while (lo + 1 < hi) {
		const mid = (lo + hi) >> 1;
		if (value(mid) <= x) lo = mid;
		else hi = mid;
	}
	return lo;
}

const sameRecord = (a: TrackPoint, b: TrackPoint) =>
	b.ts - a.ts < TWIN_MS &&
	// Bins rather than a chain of small gaps: a fast tracker would chain without end.
	Math.floor((a.ts + TWIN_MS / 2) / TWIN_MS) === Math.floor((b.ts + TWIN_MS / 2) / TWIN_MS);

function buildBlock(points: readonly TrackPoint[], from: number): Block {
	const n = points.length;
	const index = (ts: number) => floorOf(n, (i) => points[i].ts, ts);
	let i = index(from - PAD_MS);
	while (i > 0 && sameRecord(points[i - 1], points[i])) i--;
	let end = Math.min(n - 1, index(from + BLOCK_MS + PAD_MS) + 1);
	while (end < n - 1 && sameRecord(points[end], points[end + 1])) end++;

	const nodes: Node[] = [];
	const straight: boolean[] = [];
	const mPerLat = 111_195;
	const mPerLng = mPerLat * Math.cos((points[i].lat * Math.PI) / 180);
	while (i <= end) {
		let j = i + 1;
		while (j <= end && sameRecord(points[j - 1], points[j])) j++;
		const node: Node = { t: 0, lat: 0, lng: 0, s: 0, v: 0, way: 0, i: j - 1 };
		for (let k = i; k < j; k++) {
			node.t += points[k].ts / (j - i);
			node.lat += points[k].lat / (j - i);
			node.lng += points[k].lng / (j - i);
			node.v += points[k].speed / (j - i);
		}
		// The track's end records stay where they are: outside the track they are what holds.
		const endFix = i === 0 ? points[0] : j === n ? points[n - 1] : null;
		if (endFix) Object.assign(node, { t: endFix.ts, lat: endFix.lat, lng: endFix.lng });
		i = j;
		const prev = nodes[nodes.length - 1];
		if (prev) {
			const dt = node.t - prev.t;
			const d = Math.hypot((node.lat - prev.lat) * mPerLat, (node.lng - prev.lng) * mPerLng);
			const way = ((prev.v + node.v) / 2) * (dt / 3600); // km/h times ms, over 3600: metres
			node.s = prev.s + d;
			node.way = prev.way + way;
			// Both speeds 0 covers a stand and a tracker that sends no speed.
			straight.push(dt > GAP_MS || (prev.v <= 0 && node.v <= 0) || d > 2 * way + SLACK_M);
		}
		nodes.push(node);
	}

	const first: number[] = [];
	const last: number[] = [];
	for (let k = 0; k < straight.length; k++) {
		first[k] = k > 0 && !straight[k - 1] ? first[k - 1] : k;
	}
	for (let k = straight.length - 1; k >= 0; k--) {
		last[k] = k < straight.length - 1 && !straight[k + 1] ? last[k + 1] : k + 1;
	}
	return { points, length: n, from, nodes, straight, first, last, at: new Map() };
}

/** The segment holding time t: its two nodes and the time into it. */
function segmentAt(nodes: Node[], t: number): [Node, Node, number] {
	const k = floorOf(nodes.length, (i) => nodes[i].t, t);
	const a = nodes[k],
		b = nodes[k + 1];
	return [a, b, Math.min(b.t - a.t, Math.max(0, t - a.t))];
}

/** Metres of reported speed up to time t. */
function wayAt(nodes: Node[], t: number): number {
	const [a, b, x] = segmentAt(nodes, t);
	return a.way + (a.v * x + ((b.v - a.v) * x * x) / (2 * (b.t - a.t))) / 3600;
}

/** Line length minus reported way at time t. */
function excess(nodes: Node[], t: number): number {
	const [a, b, x] = segmentAt(nodes, t);
	return a.s + ((b.s - a.s) * x) / (b.t - a.t) - wayAt(nodes, t);
}

/**
 * Distance at grid step g on the paced stretch lo..hi, before the monotone limit. Beyond
 * the stretch's ends the excess is continued point-mirrored, so the correction is exact at
 * both ends and the icon meets the straight pieces next to it without a step.
 */
function distanceAt(block: Block, g: number, lo: number, hi: number): number {
	const known = block.at.get(g);
	if (known !== undefined) return known;
	const { nodes } = block;
	const a = nodes[lo].t,
		b = nodes[hi].t;
	const t = g * STEP_MS;
	let sum = 0;
	for (let k = -HALF; k <= HALF; k++) {
		let x = t + k * STEP_MS;
		let sign = 1;
		let offset = 0;
		while (x < a || x > b) {
			const edge = x < a ? a : b;
			offset += sign * 2 * excess(nodes, edge);
			sign = -sign;
			x = 2 * edge - x;
		}
		sum += (HALF + 1 - Math.abs(k)) * (offset + sign * excess(nodes, x));
	}
	// The reported way at t plus the smoothed excess.
	const out = wayAt(nodes, t) + sum / (HALF + 1) ** 2;
	block.at.set(g, out);
	return out;
}

/** Distance at grid step g: held inside the stretch and under every later one in reach. */
function limited(block: Block, g: number, lo: number, hi: number): number {
	const { nodes } = block;
	const min = nodes[lo].s;
	let out = nodes[hi].s;
	for (let k = g; k <= g + AHEAD && k * STEP_MS < nodes[hi].t; k++) {
		out = Math.min(out, distanceAt(block, k, lo, hi));
	}
	return Math.max(min, out);
}

/** The place at ts, the line's direction there and the last fix behind it. ts inside the track. */
function place(points: readonly TrackPoint[], ts: number) {
	const from = Math.floor(ts / BLOCK_MS) * BLOCK_MS;
	if (cache?.points !== points || cache.length !== points.length || cache.from !== from) {
		cache = buildBlock(points, from);
	}
	const block = cache;
	const { nodes } = block;
	// All records one: nothing to run along.
	if (nodes.length < 2)
		return { lat: nodes[0].lat, lng: nodes[0].lng, course: undefined, passed: nodes[0].i };

	const t = Math.min(nodes[nodes.length - 1].t, Math.max(nodes[0].t, ts));
	let k = floorOf(nodes.length, (i) => nodes[i].t, t);
	let f = (t - nodes[k].t) / (nodes[k + 1].t - nodes[k].t);
	if (!block.straight[k]) {
		const lo = block.first[k],
			hi = block.last[k];
		const g = Math.floor(t / STEP_MS);
		let t0 = g * STEP_MS,
			t1 = t0 + STEP_MS;
		const d0 = t0 > nodes[lo].t ? limited(block, g, lo, hi) : nodes[lo].s;
		const d1 = t1 < nodes[hi].t ? limited(block, g + 1, lo, hi) : nodes[hi].s;
		t0 = Math.max(t0, nodes[lo].t);
		t1 = Math.min(t1, nodes[hi].t);
		const d = d0 + ((d1 - d0) * (t - t0)) / (t1 - t0);
		k = lo + floorOf(hi - lo + 1, (i) => nodes[lo + i].s, d);
		const span = nodes[k + 1].s - nodes[k].s;
		f = span > 0 ? (d - nodes[k].s) / span : 0;
	}
	const a = nodes[k],
		b = nodes[k + 1];
	return {
		lat: a.lat + (b.lat - a.lat) * f,
		lng: a.lng + (b.lng - a.lng) * f,
		course: bearingBetween(a.lat, a.lng, b.lat, b.lng),
		passed: a.i
	};
}

/** The sample at ts and the index of the last fix of `points` the icon has passed. */
function along(points: readonly TrackPoint[], ts: number) {
	const at = interpolateFix(points as TrackPoint[], ts);
	if (!at) return null;
	const n = points.length;
	if (n < 2 || ts <= points[0].ts) return { sample: at, passed: 0 };
	if (ts >= points[n - 1].ts) return { sample: at, passed: n - 1 };
	const on = place(points, ts);
	const sample: FollowSample = {
		latitude: on.lat,
		longitude: on.lng,
		course: at.speed > 0 ? (on.course ?? at.course) : at.course,
		speed: at.speed
	};
	return { sample, passed: on.passed };
}

/**
 * The follow camera's target at ts: speed as the dial shows it (blend of the two reported
 * speeds), course along the line, the fix's own course where the car stands. Before the
 * first and after the last fix the end points hold. `points` ascend by ts.
 */
export function trackSample(points: readonly TrackPoint[], ts: number): FollowSample | null {
	return along(points, ts)?.sample ?? null;
}

/**
 * The same as a track point, for the marker. Altitude is blended by time. `passed` is the
 * fix the drawn line behind the marker runs through: along the line, so it need not be the
 * last one before ts.
 */
export function trackPoint(
	points: readonly TrackPoint[],
	ts: number
): (TrackPoint & { passed: number }) | null {
	const on = along(points, ts);
	if (!on) return null;
	const { sample: s, passed } = on;
	const i = floorOf(points.length, (k) => points[k].ts, ts);
	const a = points[i],
		b = points[i + 1] ?? a;
	const f = b.ts > a.ts ? Math.min(1, Math.max(0, (ts - a.ts) / (b.ts - a.ts))) : 0;
	return {
		ts,
		lat: s.latitude,
		lng: s.longitude,
		speed: s.speed,
		course: s.course ?? a.course,
		alt: a.alt + (b.alt - a.alt) * f,
		passed
	};
}
