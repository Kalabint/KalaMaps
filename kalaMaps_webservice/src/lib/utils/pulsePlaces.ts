/**
 * The maths of Pulse's Places card: the range's local days, the stays and drives
 * cut into them, what each place adds up to, and the roads driven with the number
 * of drives on each. Pure.
 */

import { cellArea, cellsToMultiPolygon } from 'h3-js';
import type { FoundPlace, OfferedWord, PlaceStay } from '$lib/shared/foundPlaces';
import { nextLocalDay, zonedMidnight } from './pulseWindow';

/** The answer of /api/pulse/places: the ground new to the device. */
export interface PulseNewGround {
	/** Cells first logged inside the range, as hex H3 indexes (h3-js reads hex). */
	newCells: string[];
	/** Cells first logged in the equally long window before the range. */
	newPrev: number;
	/** Distinct cells ever logged, as of `today`. */
	totalEver: number;
}

/** Mean res-9 cell area, km2 (101,088 m2 measured for one cell); only for counts with no ids. */
export const RES9_KM2 = 0.105;

/** Area of the given res-9 cells in km2, each at its own latitude. */
export function newGroundKm2(ids: readonly string[]): number {
	let m2 = 0;
	for (const id of ids) m2 += cellArea(id, 'm2');
	return m2 / 1e6;
}

/** km2 with as many decimals as keep two significant figures below 10. */
const fmtKm2 = (v: number): string =>
	v >= 100 ? Math.round(v).toLocaleString('en-US') : v >= 10 ? v.toFixed(0) : v.toFixed(1);

export interface NewGround {
	/** The joined cells, GeoJSON order. */
	rings: number[][][][];
	/** Where the label stands: the northernmost corner. */
	at: [number, number];
	label: string;
	title: string;
}

export function newGround(cells: readonly string[], totalEver: number): NewGround | null {
	if (!cells.length) return null;
	const rings = cellsToMultiPolygon([...cells], true);
	let at: number[] = [0, -90];
	for (const polygon of rings) for (const p of polygon[0]) if (p[1] > at[1]) at = p;
	return {
		rings,
		at: [at[0], at[1]],
		label: `new, ${fmtKm2(newGroundKm2(cells))} km²`,
		// Average area: summing cellArea over every cell ever would be tens of thousands of calls.
		title: `${fmtKm2(totalEver * RES9_KM2)} km² ever`
	};
}

// ── Days ─────────────────────────────────────────────────────────────────────

/** A local day: its label (YYYY-MM-DD) and [from, to) in epoch ms, 23 to 25 hours. */
export interface LocalDay {
	day: string;
	from: number;
	to: number;
}

/** `n` local days from `first` on, oldest first. */
export function localDays(tz: string, first: string, n: number): LocalDay[] {
	const out: LocalDay[] = [];
	let day = first;
	for (let i = 0; i < n; i++) {
		const next = nextLocalDay(tz, day);
		out.push({
			day,
			from: zonedMidnight(tz, day)!.getTime(),
			to: zonedMidnight(tz, next)!.getTime()
		});
		day = next;
	}
	return out;
}

/** The wall clock's time of day, in hours with fraction. */
export function clockFn(tz: string): (t: number) => number {
	const fmt = new Intl.DateTimeFormat('en-GB', {
		timeZone: tz,
		hour: '2-digit',
		minute: '2-digit',
		second: '2-digit',
		hourCycle: 'h23'
	});
	return (t) => {
		const parts = fmt.formatToParts(t);
		const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
		return (get('hour') % 24) + get('minute') / 60 + get('second') / 3600;
	};
}

/** The part of something that lies in one day. */
export interface Piece<T> {
	item: T;
	/** Epoch ms, clipped to the day. */
	from: number;
	to: number;
	/** The same on the day's 0 to 24 axis, by the wall clock. */
	x0: number;
	x1: number;
}

/** Cuts spans at the local midnights; one list per day, by start. */
export function cutDays<T extends { from: number; to: number }>(
	spans: readonly T[],
	days: readonly LocalDay[],
	clock: (t: number) => number
): Piece<T>[][] {
	const sorted = [...spans].sort((a, b) => a.from - b.from);
	return days.map((d) =>
		sorted
			.filter((s) => s.to > d.from && s.from < d.to)
			.map((item) => {
				const from = Math.max(item.from, d.from);
				const to = Math.min(item.to, d.to);
				const a = from === d.from ? 0 : clock(from);
				const b = to === d.to ? 24 : clock(to);
				// Within the hour the clock repeats, the end can read before the start.
				return { item, from, to, x0: Math.min(a, b), x1: Math.max(a, b) };
			})
	);
}

export type LineStyle = 'tall' | 'low' | 'calendar';

/** How the week's lines are drawn for a range of `days`. */
export const lineStyle = (days: number): LineStyle =>
	days <= 7 ? 'tall' : days <= 14 ? 'low' : 'calendar';

/** A Monday, from a YYYY-MM-DD label. */
export const isMonday = (day: string): boolean => new Date(`${day}T00:00:00Z`).getUTCDay() === 1;

// ── Places ───────────────────────────────────────────────────────────────────

export type PlaceKind = 'home' | 'work' | 'other';

/** A place with a stay in the range. */
export interface RangePlace {
	p: FoundPlace;
	kind: PlaceKind;
	/** Time there inside the range; null where no stay has both ends. */
	ms: number | null;
	visits: number;
}

/** A stay with both ends known, so that it can be drawn. */
export interface StaySpan {
	p: FoundPlace;
	kind: PlaceKind;
	from: number;
	to: number;
}

/** Whether a stay lies in [from, to), by what is known of it. */
export function touches(s: PlaceStay, from: number, to: number): boolean {
	if (s.arrived !== null && s.until !== null) return s.until > from && s.arrived < to;
	const t = (s.arrived ?? s.left)!;
	return t >= from && t < to;
}

/**
 * The places and drawable stays of [from, to), most time first. A dismissed
 * spot's stays are drawn, as the device was not somewhere unrecorded, but it is
 * no place of the card.
 */
export function rangePlaces(
	found: readonly FoundPlace[],
	words: ReadonlyMap<string, OfferedWord>,
	from: number,
	to: number
): { places: RangePlace[]; stays: StaySpan[] } {
	const places: RangePlace[] = [];
	const stays: StaySpan[] = [];
	for (const p of found) {
		const icon = p.dismissed ? undefined : p.place ? p.place.icon : words.get(p.key)?.icon;
		const kind: PlaceKind = icon === 'home' || icon === 'work' ? icon : 'other';
		let visits = 0;
		let ms: number | null = null;
		for (const s of p.stays) {
			if (!touches(s, from, to)) continue;
			visits++;
			if (s.arrived === null || s.until === null || s.until <= s.arrived) continue;
			const span = { p, kind, from: Math.max(s.arrived, from), to: Math.min(s.until, to) };
			ms = (ms ?? 0) + span.to - span.from;
			stays.push(span);
		}
		if (visits && !p.dismissed) places.push({ p, kind, ms, visits });
	}
	places.sort(
		(a, b) => (b.ms ?? -1) - (a.ms ?? -1) || b.visits - a.visits || (a.p.key < b.p.key ? -1 : 1)
	);
	return { places, stays };
}

/** Hours for the list: a decimal below ten. */
export function fmtHours(ms: number | null): string {
	if (ms === null) return '–';
	const h = ms / 3_600_000;
	return h < 9.95 ? h.toFixed(1) : String(Math.round(h));
}

// ── Roads ────────────────────────────────────────────────────────────────────

type LonLat = [number, number];

interface DriveEnds {
	startedAt: number;
	endedAt: number;
	startLat?: number;
	startLon?: number;
	endLat?: number;
	endLon?: number;
}

export interface DriveLine {
	startedAt: number;
	endedAt: number;
	points: LonLat[];
}

/**
 * The track of a whole range cut into its drives, so that nothing is drawn across
 * the time between two. `positions` ascend by ts. A drive without a fix in the
 * track gives no line: its ends alone are no road driven.
 */
export function cutTrack(
	positions: readonly { ts: number; lat: number; lng: number }[],
	drives: readonly DriveEnds[]
): DriveLine[] {
	const out: DriveLine[] = [];
	let i = 0;
	for (const d of [...drives].sort((a, b) => a.startedAt - b.startedAt)) {
		// A second to each side, so that the first and last fix fall inside.
		while (i < positions.length && positions[i].ts < d.startedAt - 1000) i++;
		const points: LonLat[] = [];
		for (let j = i; j < positions.length && positions[j].ts <= d.endedAt + 1000; j++)
			points.push([positions[j].lng, positions[j].lat]);
		if (!points.length) continue;
		// The thinned track can lack the very ends the drive list has.
		if (d.startLon !== undefined && d.startLat !== undefined)
			points.unshift([d.startLon, d.startLat]);
		if (d.endLon !== undefined && d.endLat !== undefined) points.push([d.endLon, d.endLat]);
		if (points.length < 2) continue;
		out.push({ startedAt: d.startedAt, endedAt: d.endedAt, points });
	}
	return out;
}

const M_PER_DEG = 111_195;
/** Samples along a line, and the cells whose neighbourhood counts as one road. */
const STEP_M = 25;
const CELL_M = 45;
/** Samples to each side of the median that drops a short run of another count. */
const SMOOTH = 4;
const WIDTH_MIN = 1.6;
const WIDTH_MAX = 6.2;
/** Up to this many further drives, a road gains the same width per drive. */
const WIDTH_STEPS = 7;

export interface Road {
	/** Drives sharing this stretch. */
	n: number;
	/** Line width, px. */
	w: number;
	points: LonLat[];
}

/** The lines split where the number of drives sharing them changes. */
export function roads(lines: readonly (readonly LonLat[])[]): Road[] {
	const first = lines.find((l) => l.length)?.[0];
	if (!first) return [];
	const kx = M_PER_DEG * Math.cos((first[1] * Math.PI) / 180);
	const cellOf = ([lon, lat]: LonLat): [number, number] => [
		Math.floor((lon * kx) / CELL_M),
		Math.floor((lat * M_PER_DEG) / CELL_M)
	];
	const sampled = lines.map((line) => {
		const out: { at: LonLat; vertex: boolean }[] = [];
		line.forEach(([lon, lat], i) => {
			if (i) {
				const [a, b] = line[i - 1];
				const n = Math.ceil(Math.hypot((lon - a) * kx, (lat - b) * M_PER_DEG) / STEP_M);
				for (let t = 1; t < n; t++)
					out.push({ at: [a + ((lon - a) * t) / n, b + ((lat - b) * t) / n], vertex: false });
			}
			out.push({ at: [lon, lat], vertex: true });
		});
		return out;
	});
	/** Which lines pass each cell. */
	const cells = new Map<string, number[]>();
	sampled.forEach((line, i) => {
		for (const { at } of line) {
			const key = cellOf(at).join();
			const held = cells.get(key);
			if (!held) cells.set(key, [i]);
			else if (held[held.length - 1] !== i) held.push(i);
		}
	});
	const counted = new Map<string, number>();
	const count = (at: LonLat): number => {
		const [x, y] = cellOf(at);
		const key = `${x},${y}`;
		let n = counted.get(key);
		if (n === undefined) {
			const seen = new Set<number>();
			for (let dx = -1; dx <= 1; dx++)
				for (let dy = -1; dy <= 1; dy++)
					for (const i of cells.get(`${x + dx},${y + dy}`) ?? []) seen.add(i);
			counted.set(key, (n = seen.size));
		}
		return n;
	};
	const smooth = sampled.map((line) => {
		const raw = line.map((s) => count(s.at));
		return raw.map((_, i) => {
			const near = raw.slice(Math.max(0, i - SMOOTH), i + SMOOTH + 1).sort((a, b) => a - b);
			return near[near.length >> 1];
		});
	});
	let peak = 1;
	for (const line of smooth) for (const n of line) if (n > peak) peak = n;
	const step = (WIDTH_MAX - WIDTH_MIN) / Math.max(WIDTH_STEPS, peak - 1);
	const out: Road[] = [];
	sampled.forEach((line, l) => {
		const n = smooth[l];
		let a = 0;
		for (let i = 1; i <= line.length; i++) {
			if (i < line.length && n[i] === n[a]) continue;
			const part = line.slice(a, i + 1);
			// The samples between two vertices add nothing to the drawing.
			const points = part
				.filter((s, k) => s.vertex || k === 0 || k === part.length - 1)
				.map((s) => s.at);
			if (points.length > 1) out.push({ n: n[a], w: WIDTH_MIN + step * (n[a] - 1), points });
			a = i;
		}
	});
	return out;
}
