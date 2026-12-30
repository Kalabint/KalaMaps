/**
 * The particles of the Flow view: each is let loose on a road that is driven, and walks on
 * by itself, step by step, through the direction modes of the cells, with a heading and a
 * speed of its own. Positions are Web Mercator world units (view.ts). No map and no DOM.
 *
 * The walk is the path predictor's (future_position_stats/path_integrator.py) as the flow
 * demos draw it: a fan of bearings, and in the cell each one enters all modes within a
 * window summed; the bearing wins whose cell agrees with it, is much driven, needs little
 * turn and is driven at much the particle's speed.
 */

import { inPolygon, metresPerWorld, worldX, worldY, type Polygon } from './view';

/** One direction mode of a cell: bearing (deg), km/h by distance, contributions, s per contribution, how much its directions agree (0..1). */
export type FlowMode = [number, number, number, number, number];
/** One cell of /api/h3-flow: centre, then its modes. */
export type FlowCell = [number, number, FlowMode[]];

const RAD = Math.PI / 180;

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
/** How long a particle walks before it starts elsewhere, s of driving: only to end those that
 *  go in circles. */
export const LIFE_S = 3600;
/** How far back a new particle is walked to the beginning of its road, s of driving. */
const UPSTREAM_S = 1800;
/** Where the road breaks off, as in a tunnel, it is looked for further ahead: this far in m,
 *  from this speed on and below it, at these angles, driven at this share of the speed. */
const GAP_KMH = 50;
const GAP_M = 3000;
const SLOW_GAP_M = 150;
const GAP_FAN = [0, -7, 7, -14, 14];
const GAP_SPEEDS = [0.5, 2];

export interface Particle {
	x: number;
	y: number;
	/** Radians, clockwise from north. */
	heading: number;
	kmh: number;
	/** Seconds of driving so far. */
	age: number;
}

/** A point of the way a particle came, and the seconds of driving that lead to it. */
export interface Past {
	x: number;
	y: number;
	heading: number;
	kmh: number;
	seconds: number;
}

/**
 * The lattice the cells are looked up in: buckets across the world, as a power of two, and the
 * spacing of the cells, m. A bucket is about twice the reach of cellAt at our latitude, so a
 * search takes 4; further north, where buckets shrink in metres, it takes more.
 */
const FINE = { bits: 20, spacing: 19 };
const COARSE = { bits: 17, spacing: 125 };
/** Numbers of one mode in Tile.modes: east, north, km/h, contributions, seconds, agreement. */
const MODE = 6;

/** The cells of one flow tile in a dense grid of its buckets, built once. */
export interface Tile {
	x: number;
	y: number;
	/** The first cell of each bucket, -1 where none; `next` chains them. */
	heads: Int32Array;
	next: Int32Array;
	px: Float64Array;
	py: Float64Array;
	/** Cell i's modes are first[i] up to first[i + 1]. */
	first: Int32Array;
	modes: Float64Array;
	/** The moving modes a particle can start on, and their cells. */
	seedMode: Int32Array;
	seedCell: Int32Array;
}

export function buildTile(cells: FlowCell[], z: number, x: number, y: number, fine: boolean): Tile {
	const { bits } = fine ? FINE : COARSE;
	const world = 2 ** bits;
	const side = 2 ** (bits - z);
	const tile: Tile = {
		x,
		y,
		heads: new Int32Array(side * side).fill(-1),
		next: new Int32Array(cells.length),
		px: new Float64Array(cells.length),
		py: new Float64Array(cells.length),
		first: new Int32Array(cells.length + 1),
		modes: new Float64Array(cells.reduce((n, c) => n + c[2].length, 0) * MODE),
		seedMode: new Int32Array(0),
		seedCell: new Int32Array(0)
	};
	// A centre rounded over the tile's border stays in the tile's edge bucket.
	const local = (v: number, t: number) =>
		Math.min(side - 1, Math.max(0, Math.floor(v * world) - t * side));
	const paced: number[] = [];
	let m = 0;
	cells.forEach(([lon, lat, modes], i) => {
		const px = (tile.px[i] = worldX(lon));
		const py = (tile.py[i] = worldY(lat));
		const bucket = local(py, y) * side + local(px, x);
		tile.next[i] = tile.heads[bucket];
		tile.heads[bucket] = i;
		for (const [bearing, kmh, count, perFix, r] of modes) {
			const t = perFix * count;
			tile.modes.set(
				[Math.sin(bearing * RAD), Math.cos(bearing * RAD), kmh, count, t, r],
				m * MODE
			);
			if (t > 0 && t <= MAX_S_PER_FIX * count) paced.push(m, i);
			m++;
		}
		tile.first[i + 1] = m;
	});
	tile.seedMode = Int32Array.from({ length: paced.length / 2 }, (_, i) => paced[2 * i]);
	tile.seedCell = Int32Array.from({ length: paced.length / 2 }, (_, i) => paced[2 * i + 1]);
	return tile;
}

interface Held {
	tile: Tile;
	/** Seeds inside the polygon, and how many of them have each of SEEDS' counts. */
	inside: number[];
	enough: number[];
	/** Those a particle starts on. */
	live: number[];
}

/** The driven cells of the tiles that are there, all of one zoom and hour. */
export class Field {
	private readonly tiles = new Map<number, Held>();
	private readonly world: number;
	/** Bits of a bucket number below its tile number. */
	private readonly shift: number;
	private readonly spacing: number;
	readonly step: number;
	private area: Polygon | null = null;
	private starts = 0;
	/** The last tile looked in: nearly every bucket is of the same one. */
	private seenKey = -1;
	private seen: Held | undefined;
	/** The cell cellAt found. */
	private hit: Tile | null = null;
	private cell = 0;
	/** Cells looked for so far: the measure of what a walk back or over a gap costs. */
	probes = 0;

	constructor(
		z: number,
		readonly fine: boolean
	) {
		const { bits, spacing } = fine ? FINE : COARSE;
		this.world = 2 ** bits;
		this.shift = bits - z;
		this.spacing = spacing;
		this.step = spacing * STEP;
	}

	/** How many places a particle can start on. */
	get size(): number {
		return this.starts;
	}

	private key(x: number, y: number): number {
		return x * 65536 + y;
	}

	add(tile: Tile): void {
		const held: Held = { tile, inside: [], enough: [], live: [] };
		this.sift(held);
		this.tiles.set(this.key(tile.x, tile.y), held);
		this.seenKey = -1;
		this.pool();
	}

	remove(tile: Tile): void {
		if (this.tiles.get(this.key(tile.x, tile.y))?.tile !== tile) return;
		this.tiles.delete(this.key(tile.x, tile.y));
		this.seenKey = -1;
		this.pool();
	}

	/** Particles start inside this polygon only. */
	aim(area: Polygon): void {
		this.area = area;
		for (const held of this.tiles.values()) this.sift(held);
		this.pool();
	}

	private sift(held: Held): void {
		const { tile } = held;
		held.inside = [];
		held.enough = SEEDS.map(() => 0);
		for (let s = 0; s < tile.seedMode.length; s++) {
			const c = tile.seedCell[s];
			if (this.area && !inPolygon(this.area, tile.px[c], tile.py[c])) continue;
			held.inside.push(s);
			const count = tile.modes[tile.seedMode[s] * MODE + 3];
			SEEDS.forEach((n, i) => count >= n && held.enough[i]++);
		}
	}

	private pool(): void {
		const all = [...this.tiles.values()];
		const least = SEEDS.find((_, i) => all.reduce((n, h) => n + h.enough[i], 0) >= STARTS) ?? 0;
		this.starts = 0;
		for (const held of all) {
			const { tile } = held;
			held.live = held.inside.filter((s) => tile.modes[tile.seedMode[s] * MODE + 3] >= least);
			this.starts += held.live.length;
		}
	}

	/** How many places a particle can start on in this tile. */
	sizeOf(tile: Tile): number {
		return this.tiles.get(this.key(tile.x, tile.y))?.live.length ?? 0;
	}

	/** Whether the tile under this point is there. */
	covers(x: number, y: number): boolean {
		const s = this.world / 2 ** this.shift;
		return this.tiles.has(this.key(Math.floor(x * s), Math.floor(y * s)));
	}

	private held(bx: number, by: number): Held | undefined {
		const key = this.key(bx >> this.shift, by >> this.shift);
		if (key !== this.seenKey) {
			this.seenKey = key;
			this.seen = this.tiles.get(key);
		}
		return this.seen;
	}

	/** The first cell of bucket (bx, by) in its tile's grid, -1 where none. */
	private head(tile: Tile, bx: number, by: number): number {
		const mask = (1 << this.shift) - 1;
		return tile.heads[((by & mask) << this.shift) | (bx & mask)];
	}

	/** The nearest cell within `reach` of the point, left in hit and cell. */
	private cellAt(x: number, y: number, reach: number): boolean {
		const w = this.world;
		let near = reach * reach;
		this.hit = null;
		this.probes++;
		const x1 = Math.floor((x + reach) * w);
		const y1 = Math.floor((y + reach) * w);
		for (let by = Math.floor((y - reach) * w); by <= y1; by++)
			for (let bx = Math.floor((x - reach) * w); bx <= x1; bx++) {
				const tile = this.held(bx, by)?.tile;
				if (!tile) continue;
				for (let i = this.head(tile, bx, by); i >= 0; i = tile.next[i]) {
					const dx = tile.px[i] - x;
					const dy = tile.py[i] - y;
					const d2 = dx * dx + dy * dy;
					if (d2 < near) {
						near = d2;
						this.hit = tile;
						this.cell = i;
					}
				}
			}
		return this.hit !== null;
	}

	/** A new particle, on any start or one of this tile's. */
	start(random: () => number = Math.random, of?: Tile): Particle | null {
		let held = of && this.tiles.get(this.key(of.x, of.y));
		let at = Math.floor(random() * (of ? (held?.live.length ?? 0) : this.starts));
		if (!of)
			for (held of this.tiles.values()) {
				if (at < held.live.length) break;
				at -= held.live.length;
			}
		const s = held?.live[at];
		if (held === undefined || s === undefined) return null;
		const { tile } = held;
		const c = tile.seedCell[s];
		const m = tile.seedMode[s] * MODE;
		const off = (this.spacing * 0.55) / metresPerWorld(tile.py[c]);
		return {
			x: tile.px[c] + (random() - 0.5) * off,
			y: tile.py[c] - (random() - 0.5) * off,
			heading: Math.atan2(tile.modes[m], tile.modes[m + 1]),
			kmh: Math.max(SLOWEST_KMH, tile.modes[m + 2]),
			age: 0
		};
	}

	/** `way` -1 looks behind, for where the particle has come from: the modes stay as they are. */
	private look(
		p: Particle,
		fan: number[],
		windowCos: number,
		least: number,
		scale: number,
		way = 1
	) {
		let best: {
			x: number;
			y: number;
			bearing: number;
			tile: Tile;
			cell: number;
			kmh: number | null;
		} | null = null;
		let bestScore = 0;
		const spread = SPEED_SPREAD * Math.max(p.kmh, 15);
		const length = this.step / scale;
		const reach = (this.spacing * CELL_REACH) / scale;
		for (const turn of fan) {
			const bearing = p.heading + turn * RAD;
			const e = Math.sin(bearing);
			const n = Math.cos(bearing);
			const x = p.x + way * e * length;
			const y = p.y - way * n * length;
			if (!this.cellAt(x, y, reach)) continue;
			const { modes, first } = this.hit!;
			// Summed before it is weighed: a road that crosses the border of two direction bins has
			// its evidence in both. Opposite flows gain nothing, their vectors cancel.
			let count = 0;
			let t = 0;
			let se = 0;
			let sn = 0;
			let vt = 0;
			let v2t = 0;
			for (let m = first[this.cell] * MODE; m < first[this.cell + 1] * MODE; m += MODE) {
				const me = modes[m];
				const mn = modes[m + 1];
				const kmh = modes[m + 2];
				const mt = modes[m + 4];
				if (mt <= 0 || me * e + mn * n < windowCos) continue;
				count += modes[m + 3];
				t += mt;
				se += me * modes[m + 5] * mt;
				sn += mn * modes[m + 5] * mt;
				vt += kmh * mt;
				v2t += kmh * kmh * mt;
			}
			if (count < least || t <= 0) continue;
			const agrees = (se * e + sn * n) / t;
			if (agrees <= 0) continue;
			const paced = t <= MAX_S_PER_FIX * count && vt > 0;
			const kmh = paced ? v2t / vt : null;
			const fits = kmh === null ? 1 : Math.exp(-(((kmh - p.kmh) / spread) ** 2));
			const score = agrees * Math.log1p(count) * Math.max(0, Math.cos(turn * RAD)) * fits;
			if (score > bestScore) {
				bestScore = score;
				best = { x, y, bearing, tile: this.hit!, cell: this.cell, kmh };
			}
		}
		return best;
	}

	/** Metres to the right (e, n's) of a point to the middle of the road it is on. */
	private beside(x: number, y: number, e: number, n: number, kmh: number, scale: number): number {
		const w = this.world;
		const radius = (this.spacing * 1.2) / scale;
		const slack = SAME_SPEED * Math.max(kmh, 15);
		const falloff = (this.spacing * 0.9) ** 2;
		let total = 0;
		let lateral = 0;
		const x1 = Math.floor((x + radius) * w);
		const y1 = Math.floor((y + radius) * w);
		for (let by = Math.floor((y - radius) * w); by <= y1; by++)
			for (let bx = Math.floor((x - radius) * w); bx <= x1; bx++) {
				const tile = this.held(bx, by)?.tile;
				if (!tile) continue;
				const { modes, first } = tile;
				for (let i = this.head(tile, bx, by); i >= 0; i = tile.next[i]) {
					const east = (tile.px[i] - x) * scale;
					const north = (y - tile.py[i]) * scale;
					const d2 = east * east + north * north;
					if (d2 > (this.spacing * 1.2) ** 2) continue;
					for (let m = first[i] * MODE; m < first[i + 1] * MODE; m += MODE) {
						if (modes[m] * e + modes[m + 1] * n < SAME_WAY_COS) continue;
						if (Math.abs(modes[m + 2] - kmh) > slack) continue;
						const weight = Math.log1p(modes[m + 3]) * Math.exp(-d2 / falloff);
						total += weight;
						lateral += weight * (east * n - north * e);
					}
				}
			}
		return total ? lateral / total : 0;
	}

	/**
	 * Moves a particle just started back to where its road begins, or comes into the area.
	 * Returns the way from there to the start, the next point last: it is to be driven as it is,
	 * since a walk set out at the beginning takes the busier branch at every fork and would
	 * leave the other roads empty.
	 */
	upstream(p: Particle, area: Polygon): Past[] {
		const way: Past[] = [];
		const q = { ...p };
		while (q.age < UPSTREAM_S) {
			const back = { ...q };
			const seconds = this.advance(back, -1);
			if (seconds === null || !inPolygon(area, back.x, back.y)) break;
			way.push({ x: q.x, y: q.y, heading: q.heading, kmh: q.kmh, seconds });
			Object.assign(q, back);
		}
		Object.assign(p, q, { age: 0 });
		return way;
	}

	/**
	 * Over a break in the road: moves the particle to where it goes on ahead and returns the
	 * seconds of driving that takes, or null where nothing does. Nothing is to be drawn for it.
	 */
	across(p: Particle): number | null {
		if (p.age > LIFE_S) return null;
		const scale = metresPerWorld(p.y);
		const most = p.kmh >= GAP_KMH ? GAP_M : SLOW_GAP_M;
		const reach = (this.spacing * CELL_REACH) / scale;
		for (let d = this.step + this.spacing; d <= most; d += this.spacing)
			for (const turn of GAP_FAN) {
				const bearing = p.heading + turn * RAD;
				const x = p.x + (Math.sin(bearing) * d) / scale;
				const y = p.y - (Math.cos(bearing) * d) / scale;
				if (!this.cellAt(x, y, reach)) continue;
				const on = this.look({ ...p, x, y }, FAN, WINDOW_COS, FIRM, scale)?.kmh;
				if (on == null || on < GAP_SPEEDS[0] * p.kmh || on > GAP_SPEEDS[1] * p.kmh) continue;
				const seconds = (d / Math.max(p.kmh, SLOWEST_KMH)) * 3.6;
				p.x = x;
				p.y = y;
				p.age += seconds;
				return seconds;
			}
		return null;
	}

	/**
	 * One step on, or back with `way` -1; the seconds of driving it took, or null where the
	 * field ends or its life is over.
	 */
	advance(p: Particle, way = 1): number | null {
		if (p.age > LIFE_S) return null;
		const scale = metresPerWorld(p.y);
		const next =
			this.look(p, FAN, WINDOW_COS, FIRM, scale, way) ??
			this.look(p, WIDE, WIDE_WINDOW_COS, 1, scale, way);
		if (!next) return null;
		const turn = next.bearing - p.heading;
		p.heading += TURN_SHARE * Math.atan2(Math.sin(turn), Math.cos(turn));
		const seconds = (this.step / Math.max(p.kmh, SLOWEST_KMH)) * 3.6;
		const e = Math.sin(next.bearing);
		const n = Math.cos(next.bearing);
		const off = (this.beside(next.x, next.y, e, n, p.kmh, scale) * MIDDLE_PULL) / scale;
		p.x = next.x + n * off;
		p.y = next.y + e * off;
		let count = 0;
		let t = 0;
		let vt = 0;
		const { modes, first } = next.tile;
		for (let m = first[next.cell] * MODE; m < first[next.cell + 1] * MODE; m += MODE) {
			if (modes[m] * e + modes[m + 1] * n < WINDOW_COS) continue;
			count += modes[m + 3];
			t += modes[m + 4];
			vt += modes[m + 2] * modes[m + 4];
		}
		if (t > 0 && t <= MAX_S_PER_FIX * count)
			p.kmh = Math.max(
				SLOWEST_KMH,
				p.kmh + (vt / t - p.kmh) * (1 - Math.exp(-seconds / SPEED_RELAX_S))
			);
		p.age += seconds;
		return seconds;
	}
}
