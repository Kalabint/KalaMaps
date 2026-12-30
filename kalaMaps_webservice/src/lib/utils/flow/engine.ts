/**
 * What the Flow view's worker does: loads the flow tiles of the view one by one, lets the
 * particles of swarm.ts walk in those that are there, and answers with their steps in the
 * layout of strokes.ts. No DOM and no worker global, so that it runs in a test.
 */
import {
	buildTile,
	Field,
	LIFE_S,
	type FlowCell,
	type Particle,
	type Past,
	type Tile
} from './swarm';
import { FLOATS, SCALE } from './strokes';
import { flowColor } from './colour';
import {
	FLOW_FINE_ZOOM,
	flowTiles,
	flowTileUrl,
	inPolygon,
	type Polygon,
	type TileAt
} from './view';

export type ToWorker =
	| { type: 'init'; origin: [number, number]; most: number }
	| {
			type: 'view';
			poly: Polygon;
			mid: [number, number];
			/** The tiles' zoom. */
			z: number;
			metresPerPx: number;
			hour: number | null;
	  }
	/** No flow at this zoom. */
	| { type: 'off' }
	/** Steps up to `until` on the caller's clock, s; `still`: one moment, for reduced motion. */
	| { type: 'until'; now: number; until: number; still?: boolean };

export type FlowLoad = 'loading' | 'ready' | 'empty' | 'failed';

export type FromWorker =
	| { type: 'steps'; steps: Float32Array; still?: number }
	/** `settled`: every tile of the view is there or has failed. */
	| { type: 'state'; status: FlowLoad; settled: boolean };

/** Requests at once: HTTP/1.1 gives a host no more. */
const AT_ONCE = 6;
/** Tiles kept; beyond it the farthest goes. */
const KEPT = 120;
/** Starting places to one particle: res 10 has far fewer cells along a road than res 12. These
 *  two light the map alike just either side of the zoom where the cells change. */
const PER_FINE = 110;
const PER_COARSE = 38;
const FEWEST = 30;
/** Cells looked for in one answer by walks back and over gaps, some 15 ms; the rest waits. */
const PROBES = 60_000;

interface Wanted extends TileAt {
	url: string;
}
interface Kept {
	tile: Tile;
	/** `zoom/hour`. */
	set: string;
	z: number;
}
interface Walker {
	p: Particle;
	/** When its step ends, on the clock. */
	free: number;
	/** Has yet to be moved to the beginning of its road. */
	back?: boolean;
	/** The way from there to where it started, still to be driven. */
	way?: Past[];
}
interface Loaded {
	field: Field;
	set: string;
}

export function createEngine(
	post: (message: FromWorker, transfer?: Transferable[]) => void,
	random: () => number = Math.random
) {
	let origin: [number, number] = [0, 0];
	let most = FEWEST;
	let poly: Polygon = [];
	let mid: [number, number] = [0, 0];
	let z = 0;
	let hour: number | null = null;
	/** Seconds of driving to a second of the clock. */
	let rate = 60;
	let now = 0;
	let wanted: Wanted[] = [];
	let ring: Wanted[] = [];
	const kept = new Map<string, Kept>();
	const asked = new Map<string, { abort: AbortController; arriving: boolean }>();
	const failed = new Set<string>();
	let current: Loaded | null = null;
	/** The zoom or hour before: walked in where the current one has no tile yet. */
	let before: Loaded | null = null;
	let swarm: Walker[] = [];
	/** The ground seen before the zoom or hour changed, until the new one has its tiles. */
	let crossed: Polygon | null = null;
	let said = '';
	let out = new Float32Array(1024 * FLOATS);

	const settled = () => wanted.every((t) => kept.has(t.url) || failed.has(t.url));
	/** Where new particles start. */
	const pool = () =>
		current?.field.size ? current.field : (before?.field.size && before.field) || null;
	/** As many particles as the starts in the polygon want. */
	const numberFor = (field: Field) =>
		Math.min(most, Math.max(FEWEST, Math.round(field.size / (field.fine ? PER_FINE : PER_COARSE))));
	/** How many may end without another. None while tiles are missing: the number is not known. */
	const spare = () => {
		const field = pool();
		return field && settled() ? Math.max(0, swarm.length - numberFor(field)) : 0;
	};

	function report(again = false): void {
		if (!current) return;
		const all = settled();
		if (all && before) {
			before = null;
			// The new zoom or hour has nothing here: what walked in the old one ends.
			if (!current.field.size) swarm = [];
			// Tiles that came meanwhile gave no share.
			if (crossed) spread(crossed);
			crossed = null;
		}
		const status: FlowLoad = swarm.length
			? 'ready'
			: !all
				? 'loading'
				: wanted.length && wanted.every((t) => failed.has(t.url))
					? 'failed'
					: 'empty';
		if (!again && said === `${status} ${all}`) return;
		said = `${status} ${all}`;
		post({ type: 'state', status, settled: all });
	}

	/** A walking particle starts afresh elsewhere, at its age. */
	function move(one: Walker, p: Particle): void {
		p.age = one.p.age;
		one.p = p;
		one.free = now;
		one.back = false;
		one.way = undefined;
	}

	/**
	 * Fills the swarm up to its number. A tile that has just arrived gets its share at once,
	 * from those new and then from those walking.
	 */
	function populate(arrived?: Tile): void {
		const field = pool();
		if (!field) return;
		const many = numberFor(field);
		const first = !swarm.length;
		const walking = swarm.length;
		const share =
			arrived && !before
				? Math.round((Math.max(many, walking) * field.sizeOf(arrived)) / field.size)
				: 0;
		let fresh = 0;
		while (swarm.length < many) {
			const p = field.start(random, fresh < share ? arrived : undefined);
			if (!p) break;
			// Of all ages, or they would end their lives together.
			p.age = random() * LIFE_S;
			// Not all at once: the very first set out over half a second.
			swarm.push({ p, free: now + (first ? random() * 0.5 : 0) });
			fresh++;
		}
		for (let i = fresh; i < share && walking; i++) {
			const one = swarm[Math.floor(random() * walking)];
			const p = field.start(random, arrived);
			if (!p) break;
			move(one, p);
		}
	}

	/**
	 * Ground outside `seen` gets its share at once: as many starts are drawn as particles walk,
	 * and each that lies there takes the place of one of them.
	 */
	function spread(seen: Polygon): void {
		const field = pool();
		if (!field) return;
		for (let i = 0; i < swarm.length; i++) {
			const p = field.start(random);
			if (p && !inPolygon(seen, p.x, p.y)) move(swarm[Math.floor(random() * swarm.length)], p);
		}
	}

	/** Those outside the polygon are let go and, unless there are too many, start in it. */
	function sweep(): void {
		const field = pool();
		let over = spare();
		swarm = swarm.filter((one) => {
			if (inPolygon(poly, one.p.x, one.p.y)) return true;
			if (over) {
				over--;
				return false;
			}
			const p = field?.start(random);
			// Not left waiting out a gap that the one before drove into.
			if (p) move(one, p);
			return !!p;
		});
	}

	function evict(): void {
		const needed = new Set(wanted.map((t) => t.url));
		const off = ({ tile, z }: Kept) =>
			Math.hypot((tile.x + 0.5) / 2 ** z - mid[0], (tile.y + 0.5) / 2 ** z - mid[1]);
		const spare = [...kept]
			.filter(([url]) => !needed.has(url))
			.sort((a, b) => off(b[1]) - off(a[1]));
		for (const [url, one] of spare.slice(0, Math.max(0, kept.size - KEPT))) {
			kept.delete(url);
			current?.field.remove(one.tile);
			before?.field.remove(one.tile);
		}
	}

	function arrive(t: Wanted, one: Kept): void {
		kept.set(t.url, one);
		if (current?.set === one.set) {
			current.field.add(one.tile);
			populate(one.tile);
		}
		// Should the zoom or hour come back, its field has all of its tiles.
		if (before?.set === one.set) before.field.add(one.tile);
		evict();
	}

	async function load(t: Wanted, set: string, zoom: number): Promise<void> {
		const job = { abort: new AbortController(), arriving: false };
		asked.set(t.url, job);
		try {
			const res = await fetch(t.url, { credentials: 'include', signal: job.abort.signal });
			job.arriving = true;
			if (!res.ok) throw new Error(`${res.status}`);
			const cells = (await res.json()) as FlowCell[];
			if (job.abort.signal.aborted) return;
			const tile = buildTile(cells, zoom, t.x, t.y, zoom >= FLOW_FINE_ZOOM);
			asked.delete(t.url);
			arrive(t, { tile, set, z: zoom });
		} catch {
			if (job.abort.signal.aborted) return;
			failed.add(t.url);
			asked.delete(t.url);
		}
		pump();
		report();
	}

	/** The view's tiles first; the ring around it only when the view has all of its own. */
	function pump(): void {
		if (!current) return;
		const open = (t: Wanted) => !kept.has(t.url) && !asked.has(t.url) && !failed.has(t.url);
		const all = settled();
		while (asked.size < AT_ONCE) {
			const t = wanted.find(open) ?? (all ? ring.find(open) : undefined);
			if (!t) return;
			void load(t, current.set, z);
		}
	}

	/** Requests nobody wants are aborted while nothing of the answer has come. */
	function withdraw(): void {
		const needed = new Set([...wanted, ...ring].map((t) => t.url));
		for (const [url, job] of asked) {
			if (needed.has(url) || job.arriving) continue;
			job.abort.abort();
			asked.delete(url);
		}
	}

	function view(next: Extract<ToWorker, { type: 'view' }>): void {
		const seen = poly;
		({ poly, mid, z } = next);
		const fine = z >= FLOW_FINE_ZOOM;
		hour = fine ? next.hour : null;
		// A minute of driving a second, true to scale on the ground, except where that would race or stand.
		const mpp = next.metresPerPx;
		rate = 60 * Math.min(1, mpp / 0.8) * Math.max(1, mpp / 13);
		const set = `${z}/${hour}`;
		const tiles = flowTiles(poly, mid, z);
		const named = (t: TileAt) => ({ ...t, url: flowTileUrl(z, t.x, t.y, hour) });
		const was = wanted.map((t) => t.url).join();
		wanted = tiles.view.map(named);
		ring = tiles.ring.map(named);
		// A failed tile is asked for again once the view holds others.
		if (was !== wanted.map((t) => t.url).join()) failed.clear();
		if (current?.set !== set) {
			const old: Loaded | null = current?.field.size ? current : before;
			if (before?.set === set) current = before;
			else {
				current = { field: new Field(z, fine), set };
				for (const one of kept.values()) if (one.set === set) current.field.add(one.tile);
			}
			before = old && old.set !== set ? old : null;
		}
		current.field.aim(poly);
		before?.field.aim(poly);
		withdraw();
		// While the zoom or hour changes the new ground waits for the tiles (report).
		if (before) crossed ??= seen;
		else spread(seen);
		sweep();
		populate();
		pump();
		report(true);
	}

	function off(): void {
		wanted = [];
		ring = [];
		withdraw();
		current = before = null;
		crossed = null;
		swarm = [];
		said = '';
	}

	/** The steps of all particles up to `until`. A late call leaves a gap, not a burst. */
	function walk(until: number, guard: number): number {
		let n = 0;
		let over = spare();
		// A still moment is one answer: nothing can wait.
		let probes = guard > 40 ? Infinity : PROBES;
		const counted = <T>(field: Field, work: () => T) => {
			const had = field.probes;
			const result = work();
			probes -= field.probes - had;
			return result;
		};
		for (let i = 0; i < swarm.length; i++) {
			const one = swarm[i];
			if (one.free < now) one.free = now;
			for (let k = 0; one.free <= until && k < guard; k++) {
				const field =
					before && !current!.field.covers(one.p.x, one.p.y) ? before.field : current!.field;
				if (one.back) {
					if (probes <= 0) break;
					one.way = counted(field, () => field.upstream(one.p, poly));
					one.back = false;
				}
				const ax = one.p.x;
				const ay = one.p.y;
				const past = one.way?.pop();
				let s: number | null;
				if (past) {
					const { seconds, ...at } = past;
					Object.assign(one.p, at);
					one.p.age += seconds;
					s = seconds;
				} else s = field.advance(one.p);
				if (s !== null) {
					if ((n + 1) * FLOATS > out.length) {
						const more = new Float32Array(out.length * 2);
						more.set(out);
						out = more;
					}
					const [r, g, b] = flowColor(one.p.kmh);
					const takes = s / rate;
					out.set(
						[
							(ax - origin[0]) * SCALE,
							(ay - origin[1]) * SCALE,
							(one.p.x - origin[0]) * SCALE,
							(one.p.y - origin[1]) * SCALE,
							one.free,
							takes,
							r / 255,
							g / 255,
							b / 255
						],
						n++ * FLOATS
					);
					one.free += takes;
					if (inPolygon(poly, one.p.x, one.p.y)) continue;
				} else {
					if (probes <= 0) break;
					// Unseen: the time passes and nothing is drawn.
					const gap = counted(field, () => field.across(one.p));
					if (gap !== null) {
						one.free += gap / rate;
						if (inPolygon(poly, one.p.x, one.p.y)) continue;
					}
				}
				const fresh = over ? null : pool()?.start(random);
				if (over) over--;
				if (fresh) {
					one.p = fresh;
					one.back = true;
					one.way = undefined;
					one.free = Math.max(one.free, until);
				} else swarm.splice(i--, 1);
				break;
			}
		}
		return n;
	}

	return {
		handle(message: ToWorker): void {
			if (message.type === 'init') ({ origin, most } = message);
			else if (message.type === 'view') view(message);
			else if (message.type === 'off') off();
			else if (current) {
				now = message.now;
				// A still moment is a trail's length in one go: many more steps a particle.
				const n = walk(message.until, message.still ? 200 : 40);
				if (n) {
					const steps = out.slice(0, n * FLOATS);
					post({ type: 'steps', steps, ...(message.still && { still: message.until }) }, [
						steps.buffer
					]);
				}
				report();
			}
		}
	};
}
