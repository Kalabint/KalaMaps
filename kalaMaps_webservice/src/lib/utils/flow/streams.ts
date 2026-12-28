/**
 * Streams of the Flow view: lines walked through the cells' direction modes, one per road
 * and direction, and their packing into deck.gl buffers. No map and no DOM, so the walk
 * runs in the worker and in the tests.
 *
 * The walk goes in steps of one cell spacing, keeps its heading and takes, in each cell
 * near the step, only the mode that agrees with it: two directions are never averaged.
 * What agrees pulls the line onto the middle of the road; where nothing agrees it ends.
 */
import { turboColor, SPEED_SCALE_KMH } from '$lib/utils/colormap';

/** One cell of /api/h3-flow: centre, then [bearing deg, km/h, contributions] per direction. */
export type FlowCell = [number, number, [number, number, number][]];

export interface Stream {
	/** [lon, lat] per point, smoothed, each direction on its own side where both run. */
	path: [number, number][];
	/** km/h per point. */
	speeds: number[];
	/** Metres from the first point, along the line. */
	dist: number[];
	/** How much was driven: the mean contribution count of the modes it follows. */
	weight: number;
}

export interface WalkOptions {
	/** Distance between neighbouring cell centres, m. */
	spacingM: number;
	/** How far right of the road's middle a direction runs where both run, m. */
	laneOffsetM: number;
	maxStreams: number;
	maxPoints: number;
}

const M_PER_DEG = 111_320;
const RAD = Math.PI / 180;
/** A mode agrees with the heading within this angle. */
const AGREE_COS = Math.cos(50 * RAD);
/** A mode runs the opposite way within this angle of the reversed heading. */
const OPPOSITE_COS = Math.cos(45 * RAD);
/** Shorter lines are noise: a parking lot, a lone cell. */
const MIN_POINTS = 6;

interface Mode {
	e: number;
	n: number;
	kmh: number;
	count: number;
	used: boolean;
}
interface Node {
	x: number;
	y: number;
	modes: Mode[];
}
interface Sample {
	e: number;
	n: number;
	lateral: number;
	kmh: number;
	count: number;
	fresh: boolean;
	hits: Mode[];
}
interface Point {
	x: number;
	y: number;
	e: number;
	n: number;
	kmh: number;
	count: number;
}

class Field {
	readonly nodes: Node[] = [];
	private readonly buckets = new Map<number, Node[]>();
	private readonly lon0: number;
	private readonly lat0: number;
	private readonly kx: number;
	readonly reach: number;

	constructor(
		cells: FlowCell[],
		private readonly spacing: number
	) {
		this.lon0 = cells[0]?.[0] ?? 0;
		this.lat0 = cells[0]?.[1] ?? 0;
		this.kx = M_PER_DEG * Math.cos(this.lat0 * RAD);
		this.reach = spacing * 1.3;
		for (const [lon, lat, modes] of cells) {
			const node: Node = {
				x: (lon - this.lon0) * this.kx,
				y: (lat - this.lat0) * M_PER_DEG,
				modes: modes.map(([bearing, kmh, count]) => ({
					e: Math.sin(bearing * RAD),
					n: Math.cos(bearing * RAD),
					kmh,
					count,
					used: false
				}))
			};
			this.nodes.push(node);
			const key = this.key(this.ix(node.x), this.ix(node.y));
			const bucket = this.buckets.get(key);
			if (bucket) bucket.push(node);
			else this.buckets.set(key, [node]);
		}
	}

	private ix(v: number): number {
		return Math.floor(v / this.reach);
	}
	private key(i: number, j: number): number {
		return (i + 1_000_000) * 4_000_000 + j;
	}

	lonLat(x: number, y: number): [number, number] {
		return [this.lon0 + x / this.kx, this.lat0 + y / M_PER_DEG];
	}

	private near(x: number, y: number, fn: (node: Node, d2: number) => void): void {
		const i = this.ix(x);
		const j = this.ix(y);
		const r2 = this.reach * this.reach;
		for (let a = i - 1; a <= i + 1; a++)
			for (let b = j - 1; b <= j + 1; b++)
				for (const node of this.buckets.get(this.key(a, b)) ?? []) {
					const d2 = (node.x - x) ** 2 + (node.y - y) ** 2;
					if (d2 <= r2) fn(node, d2);
				}
	}

	/** What the cells around a point say about traffic heading (e, n). */
	sample(x: number, y: number, e: number, n: number): Sample | null {
		let sw = 0;
		let se = 0;
		let sn = 0;
		let lat = 0;
		let kmh = 0;
		let count = 0;
		let fresh = false;
		const hits: Mode[] = [];
		const falloff = (this.spacing * 0.9) ** 2;
		this.near(x, y, (node, d2) => {
			let best: Mode | null = null;
			let bestCos = AGREE_COS;
			for (const m of node.modes) {
				const cos = m.e * e + m.n * n;
				if (cos >= bestCos) {
					best = m;
					bestCos = cos;
				}
			}
			if (!best) return;
			const w = Math.log1p(best.count) * Math.exp(-d2 / falloff) * bestCos;
			sw += w;
			se += w * best.e;
			sn += w * best.n;
			// Right of the heading is (n, -e).
			lat += w * ((node.x - x) * n - (node.y - y) * e);
			kmh += w * best.kmh;
			count += w * best.count;
			if (!best.used) fresh = true;
			hits.push(best);
		});
		if (sw <= 0) return null;
		const len = Math.hypot(se, sn);
		return {
			e: se / len,
			n: sn / len,
			lateral: lat / sw,
			kmh: kmh / sw,
			count: count / sw,
			fresh,
			hits
		};
	}

	/** Whether traffic the other way runs through here. */
	opposed(x: number, y: number, e: number, n: number): boolean {
		let found = false;
		this.near(x, y, (node, d2) => {
			if (found || d2 > this.spacing * this.spacing) return;
			found = node.modes.some((m) => m.e * e + m.n * n <= -OPPOSITE_COS);
		});
		return found;
	}
}

/**
 * Walks from a point with the flow (sign 1) or against it (sign -1), until nothing agrees,
 * the line has joined one already drawn, or it comes round to itself.
 */
function trace(
	field: Field,
	from: Point,
	sign: 1 | -1,
	step: number,
	limit: number,
	seen: Map<string, number>,
	hits: Mode[]
): Point[] {
	const out: Point[] = [];
	let { x, y, e, n } = from;
	let stale = 0;
	while (out.length < limit) {
		let ax = x + sign * e * step;
		let ay = y + sign * n * step;
		let s = field.sample(ax, ay, e, n);
		if (!s) {
			// One missing cell does not end a road.
			ax += sign * e * step;
			ay += sign * n * step;
			s = field.sample(ax, ay, e, n);
			if (!s) break;
		}
		// Half the sideways error at once: all of it oscillates on a noisy road.
		const qx = ax + n * s.lateral * 0.5;
		const qy = ay - e * s.lateral * 0.5;
		const he = e * 0.3 + s.e * 0.7;
		const hn = n * 0.3 + s.n * 0.7;
		const len = Math.hypot(he, hn);
		e = he / len;
		n = hn / len;
		if (sign * ((qx - x) * e + (qy - y) * n) < step * 0.3) break;
		stale = s.fresh ? 0 : stale + 1;
		if (stale > 1) break;
		const key = `${Math.round(qx / step)},${Math.round(qy / step)}`;
		const at = sign * (out.length + 1);
		const before = seen.get(key);
		if (before !== undefined && Math.abs(at - before) > 4) break;
		seen.set(key, at);
		x = qx;
		y = qy;
		out.push({ x, y, e, n, kmh: s.kmh, count: s.count });
		for (const m of s.hits) hits.push(m);
	}
	return out;
}

function median(values: number[]): number {
	const s = [...values].sort((a, b) => a - b);
	return s[s.length >> 1];
}

/** The finished line: smoothed, the slow cell of a parked car ironed out, on its lane. */
function finish(field: Field, points: Point[], laneOffsetM: number): Stream {
	let xs = points.map((p) => p.x);
	let ys = points.map((p) => p.y);
	const smooth = (v: number[]) =>
		v.map((c, i) => (i === 0 || i === v.length - 1 ? c : (v[i - 1] + 2 * c + v[i + 1]) / 4));
	for (let pass = 0; pass < 3; pass++) {
		xs = smooth(xs);
		ys = smooth(ys);
	}
	let lane: number[] = points.map((p) => (field.opposed(p.x, p.y, p.e, p.n) ? 1 : 0));
	for (let pass = 0; pass < 4; pass++) lane = smooth(lane);
	const path: [number, number][] = [];
	const speeds: number[] = [];
	const dist: number[] = [];
	let length = 0;
	let weight = 0;
	for (let i = 0; i < points.length; i++) {
		const p = points[i];
		if (i > 0) length += Math.hypot(xs[i] - xs[i - 1], ys[i] - ys[i - 1]);
		const off = lane[i] * laneOffsetM;
		path.push(field.lonLat(xs[i] + p.n * off, ys[i] - p.e * off));
		speeds.push(Math.round(median(points.slice(Math.max(0, i - 2), i + 3).map((q) => q.kmh))));
		dist.push(length);
		weight += p.count;
	}
	return { path, speeds, dist, weight: weight / points.length };
}

/** Lines covering the cells' traffic, the busiest first, up to the caps. */
export function buildStreams(cells: FlowCell[], opt: WalkOptions): Stream[] {
	const field = new Field(cells, opt.spacingM);
	const seeds: { node: Node; mode: Mode }[] = [];
	for (const node of field.nodes) for (const mode of node.modes) seeds.push({ node, mode });
	seeds.sort((a, b) => b.mode.count - a.mode.count);

	const streams: Stream[] = [];
	let points = 0;
	for (const { node, mode } of seeds) {
		if (streams.length >= opt.maxStreams || points + MIN_POINTS > opt.maxPoints) break;
		if (mode.used) continue;
		const at = field.sample(node.x, node.y, mode.e, mode.n);
		if (!at) continue;
		const start: Point = {
			x: node.x + mode.n * at.lateral * 0.5,
			y: node.y - mode.e * at.lateral * 0.5,
			e: at.e,
			n: at.n,
			kmh: at.kmh,
			count: at.count
		};
		const seen = new Map<string, number>();
		const hits: Mode[] = [mode, ...at.hits];
		const room = opt.maxPoints - points - 1;
		const ahead = trace(field, start, 1, opt.spacingM, room, seen, hits);
		const behind = trace(field, start, -1, opt.spacingM, room - ahead.length, seen, hits);
		for (const m of hits) m.used = true;
		const line = [...behind.reverse(), start, ...ahead];
		if (line.length < MIN_POINTS) continue;
		streams.push(finish(field, line, opt.laneOffsetM));
		points += line.length;
	}
	return streams;
}

// ── Drawing ──────────────────────────────────────────────────────────────────

/** Screen pixels a second per km/h: 50 km/h runs 45 px/s at any zoom. */
export const PX_PER_S_PER_KMH = 0.9;

/**
 * The busier a road, the sooner its next particle. `share` is the part of the streams in
 * the tier, the quietest first.
 */
export const TIERS = [
	{ share: 0.5, periodS: 2.8, width: 2.2, opacity: 0.55 },
	{ share: 0.35, periodS: 2.0, width: 3.2, opacity: 0.8 },
	{ share: 0.15, periodS: 1.4, width: 4.6, opacity: 1 }
];

export interface PackedTier {
	periodS: number;
	width: number;
	opacity: number;
	length: number;
	startIndices: Uint32Array;
	positions: Float64Array;
	colors: Uint8Array;
	/** When a particle passes each point, in periods: the shader draws it modulo 1. */
	times: Float32Array;
}

/**
 * Turbo for a speed, its dark end lifted towards white: crawling traffic has to show on
 * the darkened map.
 */
export function flowColor(kmh: number): [number, number, number] {
	const [r, g, b] = turboColor(kmh / SPEED_SCALE_KMH);
	const luma = 0.3 * r + 0.55 * g + 0.15 * b;
	const lift = Math.max(0, (150 - luma) / 150) * 0.55;
	return [r, g, b].map((c) => Math.round(c + (255 - c) * lift)) as [number, number, number];
}

/**
 * A view of few streams draws them wider and stronger, or they are lost on the map; a full
 * one draws them as the tiers say, or a town turns into one glare.
 */
function emphasis(streams: number): number {
	return 1 + 0.35 * Math.max(0, Math.min(1, (1500 - streams) / 1100));
}

/** The streams as one buffer set per tier. `mPerPx` is the map's scale they are timed for. */
export function packStreams(streams: Stream[], mPerPx: number): PackedTier[] {
	const order = streams.map((_, i) => i).sort((a, b) => streams[a].weight - streams[b].weight);
	let taken = 0;
	let share = 0;
	return TIERS.map((tier) => {
		share += tier.share;
		const end = Math.round(share * order.length);
		const members = order.slice(taken, end);
		taken = end;
		const total = members.reduce((sum, i) => sum + streams[i].path.length, 0);
		const packed: PackedTier = {
			periodS: tier.periodS,
			width: tier.width * emphasis(streams.length),
			opacity: Math.min(1, tier.opacity * emphasis(streams.length)),
			length: members.length,
			startIndices: new Uint32Array(members.length + 1),
			positions: new Float64Array(total * 2),
			colors: new Uint8Array(total * 4),
			times: new Float32Array(total)
		};
		let v = 0;
		members.forEach((index, k) => {
			const s = streams[index];
			packed.startIndices[k] = v;
			// Each line starts its cycle elsewhere, or the whole map blinks in step.
			let t = ((index * 0.618034) % 1) * tier.periodS;
			for (let i = 0; i < s.path.length; i++, v++) {
				if (i > 0) {
					const kmh = (s.speeds[i] + s.speeds[i - 1]) / 2;
					t += (s.dist[i] - s.dist[i - 1]) / mPerPx / (kmh * PX_PER_S_PER_KMH);
				}
				packed.positions.set(s.path[i], v * 2);
				packed.colors.set([...flowColor(s.speeds[i]), 255], v * 4);
				packed.times[v] = t / tier.periodS;
			}
		});
		packed.startIndices[members.length] = v;
		return packed;
	});
}
