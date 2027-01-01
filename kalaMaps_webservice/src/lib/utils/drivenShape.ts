/** The shape of a driven line: which fixes it needs, and its bends rounded. Pure. */

import { decimateIdx } from '$lib/utils/flybyCorridor';

type Pt = [number, number];

/** A fix is dropped where the straight line past it leaves it less than this aside. */
const ASIDE_M = 0.5;
/** Nearer than this to the last kept fix is GPS scatter, as from a car standing. */
const SCATTER_M = 3;
/** A piece has one colour: a straight keeps a fix where the speed has moved this far. */
const SPEED_STEP_KMH = 5;
/** What the direction may change by along one piece. */
const PIECE_RAD = (5 * Math.PI) / 180;
/** A sharper turn is a reversal or scatter: rounded, it would grow a loop. */
const CORNER_RAD = Math.PI / 2;

/** Metres east and north of `origin`, near enough over the length of a trail. */
function plane(origin: Pt) {
	const kx = 111_320 * Math.cos((origin[1] * Math.PI) / 180);
	const ky = 110_540;
	return {
		to: ([lon, lat]: Pt): Pt => [(lon - origin[0]) * kx, (lat - origin[1]) * ky],
		from: ([x, y]: Pt): Pt => [origin[0] + x / kx, origin[1] + y / ky]
	};
}

/** Metres from p to the segment a-b. */
function asideM(p: Pt, a: Pt, b: Pt): number {
	const dx = b[0] - a[0];
	const dy = b[1] - a[1];
	const l2 = dx * dx + dy * dy;
	const t = l2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
	return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

/** Indices of the fixes a line through `coords` needs, first and last among them. */
export function shapeIdx(coords: Pt[], kmh: readonly number[]): number[] {
	const far = decimateIdx(coords, SCATTER_M);
	if (far.length < 3) return far;
	const at = plane(coords[0]);
	const pts = far.map((i) => at.to(coords[i]));
	const keep = new Uint8Array(far.length);
	keep[0] = keep[far.length - 1] = 1;
	// The fix before as well, or the new colour would reach back over the whole straight.
	for (let i = 1, last = 0; i < far.length - 1; i++)
		if (Math.abs(kmh[far[i]] - kmh[far[last]]) >= SPEED_STEP_KMH)
			keep[i - 1] = keep[(last = i)] = 1;
	// Douglas-Peucker between the fixes kept for their speed.
	const spans: Pt[] = [];
	for (let i = 1, a = 0; i < far.length; i++) if (keep[i]) spans.push([a, (a = i)]);
	while (spans.length) {
		const [a, b] = spans.pop()!;
		let worst = 0;
		let off = ASIDE_M;
		for (let i = a + 1; i < b; i++) {
			const d = asideM(pts[i], pts[a], pts[b]);
			if (d > off) [worst, off] = [i, d];
		}
		if (!worst) continue;
		keep[worst] = 1;
		spans.push([a, worst], [worst, b]);
	}
	return far.filter((_, i) => keep[i]);
}

const angle = (ax: number, ay: number, bx: number, by: number) =>
	Math.abs(Math.atan2(ax * by - ay * bx, ax * bx + ay * by));

/** Appends the Bezier's points after `a`, halved until its control polygon turns little enough. */
function flatten(a: Pt, b: Pt, c: Pt, d: Pt, out: Pt[], depth = 0): void {
	const legs = [
		[b[0] - a[0], b[1] - a[1]],
		[c[0] - b[0], c[1] - b[1]],
		[d[0] - c[0], d[1] - c[1]]
	].filter(([x, y]) => x || y);
	let turn = 0;
	for (let i = 1; i < legs.length; i++) turn += angle(...(legs[i - 1] as Pt), ...(legs[i] as Pt));
	if (turn <= PIECE_RAD || depth === 6) {
		out.push(d);
		return;
	}
	const mid = (p: Pt, q: Pt): Pt => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
	const ab = mid(a, b);
	const bc = mid(b, c);
	const cd = mid(c, d);
	const abc = mid(ab, bc);
	const bcd = mid(bc, cd);
	const m = mid(abc, bcd);
	flatten(a, ab, abc, m, out, depth + 1);
	flatten(m, bcd, cd, d, out, depth + 1);
}

/**
 * A curve through every point of `coords`, as one polyline per hop. At a point the
 * line heads half way between its two hops, with handles a third of the shorter one,
 * so a long straight next to a tight bend does not bow. A straight hop stays two
 * points. No two neighbouring points may be equal.
 */
export function roundBends(coords: Pt[]): Pt[][] {
	if (coords.length < 2) return [];
	const at = plane(coords[0]);
	const pts = coords.map(at.to);
	const hops = pts.slice(1).map((q, i) => {
		const x = q[0] - pts[i][0];
		const y = q[1] - pts[i][1];
		const len = Math.hypot(x, y);
		return { x: x / len, y: y / len, len };
	});
	// The handle at each point, metres; zero at the ends and at a sharp corner.
	const handles = pts.map((_, i): Pt => {
		const a = hops[i - 1];
		const b = hops[i];
		if (!a || !b || angle(a.x, a.y, b.x, b.y) > CORNER_RAD) return [0, 0];
		const h = Math.min(a.len, b.len) / 3 / Math.hypot(a.x + b.x, a.y + b.y);
		return [(a.x + b.x) * h, (a.y + b.y) * h];
	});
	return hops.map((_, i) => {
		const a = pts[i];
		const d = pts[i + 1];
		const line: Pt[] = [a];
		flatten(
			a,
			[a[0] + handles[i][0], a[1] + handles[i][1]],
			[d[0] - handles[i + 1][0], d[1] - handles[i + 1][1]],
			d,
			line
		);
		// The ends are the fixes themselves, not there and back through the plane.
		return [coords[i], ...line.slice(1, -1).map(at.from), coords[i + 1]];
	});
}
