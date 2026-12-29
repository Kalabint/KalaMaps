/**
 * The particles of the Flow view: each is let loose on a road that is driven, and walks on
 * by itself, step by step, through the direction modes of the cells, with a heading and a
 * speed of its own. No map and no DOM.
 *
 * The walk is the path predictor's (future_position_stats/path_integrator.py) as the flow
 * demos draw it: a fan of bearings, and in the cell each one enters all modes within a
 * window summed; the bearing wins whose cell agrees with it, is much driven, needs little
 * turn and is driven at much the particle's speed.
 */

/** One direction mode of a cell: bearing (deg), km/h by distance, contributions, s per contribution, how much its directions agree (0..1). */
export type FlowMode = [number, number, number, number, number];
/** One cell of /api/h3-flow: centre, then its modes. */
export type FlowCell = [number, number, FlowMode[]];

const RAD = Math.PI / 180;
const M_PER_DEG = 111_320;

// Lengths in cell spacings: 25 m and 12 m at res 12.
const STEP = 1.32;
const CELL_REACH = 0.64;
const FAN = [0, -10, 10, -20, 20, -30, 30, -40, 40, -50, 50, -60, 60];
const WIDE = [...FAN, -70, 70, -80, 80, -90, 90];
/** The modes summed lie within this angle of the bearing. */
const WINDOW_COS = Math.cos(60 * RAD);
const WIDE_WINDOW_COS = Math.cos(90 * RAD);
/** Contributions of the window for a road; where none has them, one is enough. */
const FIRM = 3;
/** More seconds a contribution are standing time: such cells steer, but say nothing about speed. */
const MAX_S_PER_FIX = 2;
const TURN_SHARE = 0.45;
const SPEED_RELAX_S = 8;
const SPEED_SPREAD = 0.6;
const SLOWEST_KMH = 5;
/** Modes of the same road: this close in direction, and in speed by this share. */
const SAME_WAY_COS = 0.9;
const SAME_SPEED = 0.35;
/** How far a step is moved towards the middle of its road, which the modes beside it show. */
const MIDDLE_PULL = 0.5;
/** Contributions of a mode a particle starts on. One hour of the day has few such modes: where a
 *  field has not STARTS of them the next figure counts, and at last any mode does. */
const SEEDS = [5, 3];
const STARTS = 20;
/** How long a particle walks before it starts elsewhere, s of driving. */
export const LIFE_S = 600;

interface Mode {
	e: number;
	n: number;
	kmh: number;
	count: number;
	/** Seconds in the cell. */
	t: number;
	/** How much the directions in it agree. */
	r: number;
}
interface Node {
	x: number;
	y: number;
	modes: Mode[];
}

export interface Particle {
	x: number;
	y: number;
	/** Radians, clockwise from north. */
	heading: number;
	kmh: number;
	/** Seconds of driving so far. */
	age: number;
}

/** The driven cells around the view, as metres east and north of `origin`. */
export class Field {
	private readonly buckets = new Map<number, Node[]>();
	private readonly starts: { node: Node; mode: Mode }[];
	private readonly kx: number;
	readonly step: number;

	constructor(
		cells: FlowCell[],
		private readonly origin: [number, number],
		private readonly spacing: number
	) {
		this.kx = M_PER_DEG * Math.cos(origin[1] * RAD);
		this.step = spacing * STEP;
		const paced: { node: Node; mode: Mode }[] = [];
		for (const [lon, lat, modes] of cells) {
			const node: Node = {
				x: (lon - origin[0]) * this.kx,
				y: (lat - origin[1]) * M_PER_DEG,
				modes: modes.map(([bearing, kmh, count, perFix, r]) => ({
					e: Math.sin(bearing * RAD),
					n: Math.cos(bearing * RAD),
					kmh,
					count,
					t: perFix * count,
					r
				}))
			};
			const key = this.key(this.ix(node.x), this.ix(node.y));
			const bucket = this.buckets.get(key);
			if (bucket) bucket.push(node);
			else this.buckets.set(key, [node]);
			for (const mode of node.modes)
				if (mode.t > 0 && mode.t <= MAX_S_PER_FIX * mode.count) paced.push({ node, mode });
		}
		const least = SEEDS.find((n) => paced.filter((s) => s.mode.count >= n).length >= STARTS) ?? 0;
		this.starts = paced.filter((s) => s.mode.count >= least);
	}

	/** How many places a particle can start on. */
	get size(): number {
		return this.starts.length;
	}

	private ix(v: number): number {
		return Math.floor(v / this.spacing);
	}
	private key(i: number, j: number): number {
		return (i + 1_000_000) * 4_000_000 + j;
	}

	private cellAt(x: number, y: number): Node | null {
		const i = this.ix(x);
		const j = this.ix(y);
		let best: Node | null = null;
		let near = (this.spacing * CELL_REACH) ** 2;
		for (let a = i - 1; a <= i + 1; a++)
			for (let b = j - 1; b <= j + 1; b++)
				for (const node of this.buckets.get(this.key(a, b)) ?? []) {
					const d2 = (node.x - x) ** 2 + (node.y - y) ** 2;
					if (d2 < near) {
						near = d2;
						best = node;
					}
				}
		return best;
	}

	start(random: () => number = Math.random): Particle | null {
		const s = this.starts[Math.floor(random() * this.starts.length)];
		if (!s) return null;
		const off = this.spacing * 0.55;
		return {
			x: s.node.x + (random() - 0.5) * off,
			y: s.node.y + (random() - 0.5) * off,
			heading: Math.atan2(s.mode.e, s.mode.n),
			kmh: Math.max(SLOWEST_KMH, s.mode.kmh),
			age: 0
		};
	}

	private look(p: Particle, fan: number[], windowCos: number, least: number) {
		let best: { x: number; y: number; bearing: number; node: Node } | null = null;
		let bestScore = 0;
		const spread = SPEED_SPREAD * Math.max(p.kmh, 15);
		for (const turn of fan) {
			const bearing = p.heading + turn * RAD;
			const e = Math.sin(bearing);
			const n = Math.cos(bearing);
			const x = p.x + e * this.step;
			const y = p.y + n * this.step;
			const node = this.cellAt(x, y);
			if (!node) continue;
			// Summed before it is weighed: a road that crosses the border of two direction bins has
			// its evidence in both. Opposite flows gain nothing, their vectors cancel.
			let count = 0;
			let t = 0;
			let se = 0;
			let sn = 0;
			let vt = 0;
			let v2t = 0;
			for (const m of node.modes) {
				if (m.t <= 0 || m.e * e + m.n * n < windowCos) continue;
				count += m.count;
				t += m.t;
				se += m.e * m.r * m.t;
				sn += m.n * m.r * m.t;
				vt += m.kmh * m.t;
				v2t += m.kmh * m.kmh * m.t;
			}
			if (count < least || t <= 0) continue;
			const agrees = (se * e + sn * n) / t;
			if (agrees <= 0) continue;
			const paced = t <= MAX_S_PER_FIX * count && vt > 0;
			const fits = paced ? Math.exp(-(((v2t / vt - p.kmh) / spread) ** 2)) : 1;
			const score = agrees * Math.log1p(count) * Math.max(0, Math.cos(turn * RAD)) * fits;
			if (score > bestScore) {
				bestScore = score;
				best = { x, y, bearing, node };
			}
		}
		return best;
	}

	/** Metres to the right (e, n's) of a point to the middle of the road it is on. */
	private beside(x: number, y: number, e: number, n: number, kmh: number): number {
		const i = this.ix(x);
		const j = this.ix(y);
		const slack = SAME_SPEED * Math.max(kmh, 15);
		const falloff = (this.spacing * 0.9) ** 2;
		let total = 0;
		let lateral = 0;
		for (let a = i - 1; a <= i + 1; a++)
			for (let b = j - 1; b <= j + 1; b++)
				for (const node of this.buckets.get(this.key(a, b)) ?? []) {
					const d2 = (node.x - x) ** 2 + (node.y - y) ** 2;
					if (d2 > (this.spacing * 1.2) ** 2) continue;
					for (const m of node.modes) {
						if (m.e * e + m.n * n < SAME_WAY_COS || Math.abs(m.kmh - kmh) > slack) continue;
						const w = Math.log1p(m.count) * Math.exp(-d2 / falloff);
						total += w;
						lateral += w * ((node.x - x) * n - (node.y - y) * e);
					}
				}
		return total ? lateral / total : 0;
	}

	/** One step on; the seconds of driving it took, or null where the field ends or its life is over. */
	advance(p: Particle): number | null {
		if (p.age > LIFE_S) return null;
		const next = this.look(p, FAN, WINDOW_COS, FIRM) ?? this.look(p, WIDE, WIDE_WINDOW_COS, 1);
		if (!next) return null;
		const turn = next.bearing - p.heading;
		p.heading += TURN_SHARE * Math.atan2(Math.sin(turn), Math.cos(turn));
		const seconds = (this.step / Math.max(p.kmh, SLOWEST_KMH)) * 3.6;
		const e = Math.sin(next.bearing);
		const n = Math.cos(next.bearing);
		const off = this.beside(next.x, next.y, e, n, p.kmh) * MIDDLE_PULL;
		p.x = next.x + n * off;
		p.y = next.y - e * off;
		let count = 0;
		let t = 0;
		let vt = 0;
		for (const m of next.node.modes) {
			if (m.e * e + m.n * n < WINDOW_COS) continue;
			count += m.count;
			t += m.t;
			vt += m.kmh * m.t;
		}
		if (t > 0 && t <= MAX_S_PER_FIX * count)
			p.kmh = Math.max(
				SLOWEST_KMH,
				p.kmh + (vt / t - p.kmh) * (1 - Math.exp(-seconds / SPEED_RELAX_S))
			);
		p.age += seconds;
		return seconds;
	}

	lonLat(x: number, y: number): [number, number] {
		return [this.origin[0] + x / this.kx, this.origin[1] + y / M_PER_DEG];
	}
	metres(lon: number, lat: number): [number, number] {
		return [(lon - this.origin[0]) * this.kx, (lat - this.origin[1]) * M_PER_DEG];
	}
}
