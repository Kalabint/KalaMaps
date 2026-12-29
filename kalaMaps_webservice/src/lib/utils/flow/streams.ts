/**
 * Streams of the Flow view: lines walked through the cells' direction modes, one per road
 * and direction, and their packing into deck.gl buffers. No map and no DOM, so the walk
 * runs in the worker and in the tests.
 *
 * The walk is the path predictor's (future_position_stats/path_integrator.py): each step
 * looks into a fan ahead, takes the one mode there that fits best and matches its speed.
 * Modes are never averaged into a course, or a ramp beside a motorway bends both. Only
 * the modes of the same road, way and speed pull the line onto the road's middle.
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

// Lengths in cell spacings.
const STEP = 5 / 6;
/** Up to this cell spacing, m, a step that finds nothing looks twice as far. */
const BRIDGE_MAX_SPACING_M = 50;
/** A step's bearing is answered by the cell whose centre lies this close to its end. */
const CELL_REACH = 2 / 3;
/** The modes that pull the line onto the road's middle lie this close. */
const MIDDLE_REACH = 1.2;

/** The bearings a step tries, from its heading. */
const FAN = [-60, -50, -40, -30, -20, -10, 0, 10, 20, 30, 40, 50, 60].map((d) => d * RAD);
/** A mode leads on within this angle of the bearing to its cell. */
const AHEAD_COS = Math.cos(40 * RAD);
/** Contributions for a mode to lead a line on; where none has them, one does. */
const FIRM = 3;
/** Contributions for a mode to start a line: fewer than to lead, or quiet streets get none. */
const SEED = 2;
/** How far the heading turns towards the bearing chosen. */
const TURN_SHARE = 0.45;
/** A mode's speed fits within this share of the walker's, taken as at least the floor. */
const SPEED_SPREAD = 0.6;
const SPEED_FLOOR_KMH = 15;
/** The walker's speed follows the road's with this time constant, s. */
const SPEED_RELAX_S = 8;
/** Modes of the same road: this close in direction, and in speed by this share. */
const SAME_WAY_COS = 0.9;
const SAME_SPEED = 0.35;
/** How far the line moves towards the road's middle. */
const MIDDLE_PULL = 0.8;
/** A mode runs the opposite way within this angle of the reversed heading. */
const OPPOSITE_COS = Math.cos(45 * RAD);
/** Shorter lines are noise: a parking lot, a lone cell. */
const MIN_POINTS = 8;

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
/** A point of a line, with the mode it follows. */
interface Point {
	x: number;
	y: number;
	e: number;
	n: number;
	kmh: number;
	count: number;
}
interface Choice {
	x: number;
	y: number;
	bearing: number;
	mode: Mode;
}

const pointOn = (x: number, y: number, { e, n, kmh, count }: Mode): Point => ({
	x,
	y,
	e,
	n,
	kmh,
	count
});

class Field {
	readonly nodes: Node[] = [];
	readonly step: number;
	private readonly buckets = new Map<number, Node[]>();
	private readonly lon0: number;
	private readonly lat0: number;
	private readonly kx: number;
	/** The side of a bucket: no search reaches further. */
	private readonly bucket: number;

	constructor(
		cells: FlowCell[],
		private readonly spacing: number
	) {
		this.lon0 = cells[0]?.[0] ?? 0;
		this.lat0 = cells[0]?.[1] ?? 0;
		this.kx = M_PER_DEG * Math.cos(this.lat0 * RAD);
		this.step = spacing * STEP;
		this.bucket = spacing * MIDDLE_REACH;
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
		return Math.floor(v / this.bucket);
	}
	private key(i: number, j: number): number {
		return (i + 1_000_000) * 4_000_000 + j;
	}

	lonLat(x: number, y: number): [number, number] {
		return [this.lon0 + x / this.kx, this.lat0 + y / M_PER_DEG];
	}

	private near(x: number, y: number, r: number, fn: (node: Node, d2: number) => void): void {
		const i = this.ix(x);
		const j = this.ix(y);
		for (let a = i - 1; a <= i + 1; a++)
			for (let b = j - 1; b <= j + 1; b++)
				for (const node of this.buckets.get(this.key(a, b)) ?? []) {
					const d2 = (node.x - x) ** 2 + (node.y - y) ** 2;
					if (d2 <= r * r) fn(node, d2);
				}
	}

	private cellAt(x: number, y: number): Node | null {
		let best: Node | null = null;
		let bestD2 = Infinity;
		this.near(x, y, this.spacing * CELL_REACH, (node, d2) => {
			if (d2 < bestD2) {
				best = node;
				bestD2 = d2;
			}
		});
		return best;
	}

	/**
	 * The one mode ahead that a walker takes, a firm one before a thin one. Where the fan
	 * finds nothing on fine cells it looks twice as far: one missing cell does not end a
	 * road. Across coarse cells that reaches the next road.
	 */
	choose(x: number, y: number, heading: number, kmh: number, sign: 1 | -1): Choice | null {
		return (
			this.look(x, y, heading, kmh, sign, this.step, FIRM) ??
			this.look(x, y, heading, kmh, sign, this.step, 1) ??
			(this.spacing <= BRIDGE_MAX_SPACING_M
				? this.look(x, y, heading, kmh, sign, 2 * this.step, 1)
				: null)
		);
	}

	/**
	 * The best mode a fan of steps of `reach` metres ends on: busy, little of a turn, its
	 * speed like the walker's. `sign` -1 walks against the traffic, so the modes run the
	 * other way.
	 */
	private look(
		x: number,
		y: number,
		heading: number,
		kmh: number,
		sign: 1 | -1,
		reach: number,
		least: number
	): Choice | null {
		const spread = SPEED_SPREAD * Math.max(kmh, SPEED_FLOOR_KMH);
		let best: Choice | null = null;
		let bestScore = 0;
		for (const turn of FAN) {
			const bearing = heading + turn;
			const e = Math.sin(bearing);
			const n = Math.cos(bearing);
			const ax = x + e * reach;
			const ay = y + n * reach;
			for (const mode of this.cellAt(ax, ay)?.modes ?? []) {
				const agrees = sign * (mode.e * e + mode.n * n);
				if (agrees < AHEAD_COS || mode.count < least) continue;
				const fits = Math.exp(-(((mode.kmh - kmh) / spread) ** 2));
				const score = agrees * Math.log1p(mode.count) * Math.cos(turn) * fits;
				if (score > bestScore) {
					best = { x: ax, y: ay, bearing, mode };
					bestScore = score;
				}
			}
		}
		return best;
	}

	/**
	 * A point beside a mode's road, moved towards the middle of it, and the modes that say
	 * where that is: those around it that go the same way at much the same speed.
	 */
	settle(x: number, y: number, mode: Mode): { x: number; y: number; road: Mode[] } {
		let total = 0;
		let lateral = 0;
		const road: Mode[] = [];
		const falloff = (this.spacing * 0.9) ** 2;
		const slack = SAME_SPEED * Math.max(mode.kmh, SPEED_FLOOR_KMH);
		this.near(x, y, this.spacing * MIDDLE_REACH, (node, d2) => {
			for (const m of node.modes) {
				if (m.e * mode.e + m.n * mode.n < SAME_WAY_COS) continue;
				if (Math.abs(m.kmh - mode.kmh) > slack) continue;
				const w = Math.log1p(m.count) * Math.exp(-d2 / falloff);
				total += w;
				// Right of the mode's direction is (n, -e).
				lateral += w * ((node.x - x) * mode.n - (node.y - y) * mode.e);
				road.push(m);
			}
		});
		const off = total ? (lateral / total) * MIDDLE_PULL : 0;
		return { x: x + mode.n * off, y: y - mode.e * off, road };
	}

	/** Whether traffic the other way runs through here. */
	opposed(x: number, y: number, e: number, n: number): boolean {
		let found = false;
		this.near(x, y, this.spacing, (node) => {
			found ||= node.modes.some((m) => m.e * e + m.n * n <= -OPPOSITE_COS);
		});
		return found;
	}
}

/**
 * Walks from a line's first point with the traffic (sign 1) or against it (sign -1), until
 * nothing ahead answers, two steps in a row are on modes of earlier lines, or it comes
 * round to itself or to `other`, the half walked before. `own` collects the line's modes.
 */
function trace(
	field: Field,
	from: Point,
	sign: 1 | -1,
	limit: number,
	own: Set<Mode>,
	other: Point[]
): Point[] {
	const out: Point[] = [];
	const near2 = (field.step * 0.6) ** 2;
	let { x, y, kmh } = from;
	let heading = Math.atan2(sign * from.e, sign * from.n);
	let stale = 0;
	while (out.length < limit) {
		const next = field.choose(x, y, heading, kmh, sign);
		if (!next) break;
		const { mode } = next;
		const at = field.settle(next.x, next.y, mode);
		const meets = (p: Point) => (p.x - at.x) ** 2 + (p.y - at.y) ** 2 < near2;
		// The last few points are where it has just come from.
		if (own.has(mode) && (out.slice(0, -6).some(meets) || other.some(meets))) break;
		stale = mode.used ? stale + 1 : 0;
		x = at.x;
		y = at.y;
		const turn = next.bearing - heading;
		heading += TURN_SHARE * Math.atan2(Math.sin(turn), Math.cos(turn));
		const seconds = (field.step / Math.max(kmh, 5)) * 3.6;
		kmh = Math.max(5, kmh + (mode.kmh - kmh) * (1 - Math.exp(-seconds / SPEED_RELAX_S)));
		out.push(pointOn(x, y, mode));
		own.add(mode);
		for (const m of at.road) own.add(m);
		if (stale > 1) break;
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
	for (let pass = 0; pass < 2; pass++) {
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
	for (const node of field.nodes)
		for (const mode of node.modes) if (mode.count >= SEED) seeds.push({ node, mode });
	seeds.sort((a, b) => b.mode.count - a.mode.count);

	const streams: Stream[] = [];
	let points = 0;
	for (const { node, mode } of seeds) {
		if (streams.length >= opt.maxStreams || points + MIN_POINTS > opt.maxPoints) break;
		if (mode.used) continue;
		const at = field.settle(node.x, node.y, mode);
		const start = pointOn(at.x, at.y, mode);
		const own = new Set([mode, ...at.road]);
		const room = opt.maxPoints - points - 1;
		const ahead = trace(field, start, 1, room, own, []);
		const behind = trace(field, start, -1, room - ahead.length, own, ahead);
		for (const m of own) m.used = true;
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
