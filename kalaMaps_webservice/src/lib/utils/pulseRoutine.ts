/**
 * Pulse "about you" maths: how much the chosen range looks like the usual weeks
 * before it. Pure functions; the queries live in server/storage/pulseRoutine.ts.
 *
 * TIME SHARE. Each logged hour counts 1 and is split over its cells (1/n
 * each). Counting every cell-hour as 1 lets one driving hour (many cells)
 * outweigh a dwell hour ~30:1 and makes a quiet week read as a break in routine.
 * Routine = 1 - JSD(share(W), share(B)), base-2 JSD, so the score is in [0, 1].
 *
 * WINDOWS come from the caller: W = the chosen range (its local days ending
 * today), B = the 56 days before W. The default is 7 days (W_DAYS); the tiles
 * follow the page's range. An hour row's instant is its UTC day + hod; only the
 * time-of-day blocks look at local time.
 */

export const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
export const W_DAYS = 7;
export const B_DAYS = 56;
export const B_WEEKS = B_DAYS / W_DAYS;
/** Oldest history the usual range needs: 8 earlier weeks plus their own 56 days. */
export const HISTORY_DAYS = W_DAYS * 9 + B_DAYS;
/** Thin rules: fewer logged hours than this and the score is not shown. */
export const MIN_HOURS_W = 10;
export const MIN_HOURS_B = 80;
export const MIN_HOURS_BLOCK = 5;
/** The one baseline rule: B with fewer logged hours has no "usual" to compare against. */
export const baselineThin = (hoursB: number) => hoursB < MIN_HOURS_B;
export const THIN_FRACTION = 0.5;
export const BLOCKS: readonly [number, number][] = [
	[0, 6],
	[6, 12],
	[12, 18],
	[18, 24]
];
export const PLACE_RADIUS_M = 300;
export const KNOWN_MIN_ENDS = 2;
export const USUAL_SHARE = 0.9;
export const LENGTH_BINS_KM: readonly number[] = [0, 1, 3, 10, 30, 100];
export const LENGTH_LABELS = ['<1', '1–3', '3–10', '10–30', '30–100', '100+'] as const;

/** One logged hour: its UTC hour start (epoch ms) and the res-9 cells touched. */
export interface HourRow {
	t: number;
	cells: string[];
}
export interface RoutineTrip {
	startedAt: number;
	distanceM: number;
	startLon: number;
	startLat: number;
	endLon: number;
	endLat: number;
}
export type Share = Map<string, number>;

/** Per-cell time share over the hour rows in [from, to) passing `keep`; hours = rows used. */
export function buildShare(
	rows: HourRow[],
	from: number,
	to: number,
	keep?: (r: HourRow) => boolean
): { share: Share; hours: number } {
	const share: Share = new Map();
	let hours = 0;
	for (const r of rows) {
		if (r.t < from || r.t >= to || r.cells.length === 0) continue;
		if (keep && !keep(r)) continue;
		hours++;
		const w = 1 / r.cells.length;
		for (const c of r.cells) share.set(c, (share.get(c) ?? 0) + w);
	}
	return { share, hours };
}

/** Base-2 Jensen-Shannon divergence of two (unnormalised) shares, in [0, 1]. */
export function jsd(P: Share, Q: Share): number {
	let sp = 0;
	let sq = 0;
	for (const v of P.values()) sp += v;
	for (const v of Q.values()) sq += v;
	if (sp <= 0 || sq <= 0) return NaN;
	let s = 0;
	const keys = new Set([...P.keys(), ...Q.keys()]);
	for (const k of keys) {
		const p = (P.get(k) ?? 0) / sp;
		const q = (Q.get(k) ?? 0) / sq;
		const m = (p + q) / 2;
		if (p > 0) s += 0.5 * p * Math.log2(p / m);
		if (q > 0) s += 0.5 * q * Math.log2(q / m);
	}
	return Math.min(1, Math.max(0, s));
}

export interface RoutineScore {
	/** 1 - JSD in [0, 1]; null when thin. */
	score: number | null;
	hoursW: number;
	hoursB: number;
	/** Usual logged hours per week: hoursB / 8. */
	usualHours: number;
}

/** The routine score of W against B, under the thin rule for `minW`/`minB`. */
export function routineScore(
	rows: HourRow[],
	w: [number, number],
	b: [number, number],
	opts: { minW?: number; minB?: number; keep?: (r: HourRow) => boolean } = {}
): RoutineScore {
	const minW = opts.minW ?? MIN_HOURS_W;
	const minB = opts.minB ?? MIN_HOURS_B;
	const W = buildShare(rows, w[0], w[1], opts.keep);
	const B = buildShare(rows, b[0], b[1], opts.keep);
	const usualHours = B.hours / B_WEEKS;
	const thin =
		W.hours < Math.max(minW, THIN_FRACTION * usualHours) || B.hours < minB || B.hours === 0;
	const d = thin ? NaN : jsd(W.share, B.share);
	return {
		score: Number.isNaN(d) ? null : 1 - d,
		hoursW: W.hours,
		hoursB: B.hours,
		usualHours
	};
}

export interface UsualRange {
	min: number;
	median: number;
	max: number;
	/** How many of the 8 earlier weeks had a score. */
	n: number;
}

/**
 * Scores of the 8 earlier 7-day windows before `anchor` (W_k, k = 1..8), each vs
 * its own 56 days: the spread a routine score is read against, whatever the
 * chosen range's length.
 */
export function usualRange(rows: HourRow[], anchor: number): UsualRange | null {
	const scores: number[] = [];
	for (let k = 1; k <= 8; k++) {
		const w1 = anchor - W_DAYS * k * DAY_MS;
		const w0 = w1 - W_DAYS * DAY_MS;
		const s = routineScore(rows, [w0, w1], [w0 - B_DAYS * DAY_MS, w0]).score;
		if (s !== null) scores.push(s);
	}
	if (scores.length === 0) return null;
	scores.sort((a, b) => a - b);
	return {
		min: scores[0],
		median: median(scores)!,
		max: scores[scores.length - 1],
		n: scores.length
	};
}

export function median(xs: number[]): number | null {
	if (xs.length === 0) return null;
	const s = [...xs].sort((a, b) => a - b);
	const m = s.length >> 1;
	return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export interface BlockScore extends RoutineScore {
	/** First local hour of the block, inclusive. */
	from: number;
	/** Last local hour, exclusive. */
	to: number;
	/** Hours the block holds in a week. */
	possible: number;
}

/**
 * The routine score per local time-of-day block. `localHour` maps an instant to
 * 0..23; `days` is W's length in days, so `possible` is the hours the block
 * holds across all of W.
 */
export function blockScores(
	rows: HourRow[],
	w: [number, number],
	b: [number, number],
	localHour: (t: number) => number,
	days = W_DAYS
): BlockScore[] {
	return BLOCKS.map(([from, to]) => {
		const keep = (r: HourRow) => {
			const h = localHour(r.t);
			return h >= from && h < to;
		};
		const s = routineScore(rows, w, b, { minW: MIN_HOURS_BLOCK, minB: 1, keep });
		return { ...s, from, to, possible: (to - from) * days };
	});
}

export interface HourlyScores {
	/** Local day labels of W, oldest first. */
	days: string[];
	/** scores[day][local hour 0..23]; null = not logged, or no usual for that hour of day. */
	scores: (number | null)[][];
	/** The logged hours without a score for want of a usual: [day index, local hour]. */
	unscored: [number, number][];
}

/**
 * One routine score per local day x local hour of W: 1 - JSD(that hour's cells,
 * the baseline's cells for the same local hour of day). Missing stays null: no
 * hour row, or a baseline hour of day with under MIN_HOURS_BLOCK hours. The 24
 * baselines are built once.
 */
export function hourlyScores(
	rows: HourRow[],
	w: [number, number],
	b: [number, number],
	localHour: (t: number) => number,
	localDay: (t: number) => string
): HourlyScores {
	const base = Array.from({ length: 24 }, (_, h) =>
		buildShare(rows, b[0], b[1], (r) => localHour(r.t) === h)
	);
	const byT = new Map<number, HourRow>();
	for (const r of rows) if (r.t >= w[0] && r.t < w[1]) byT.set(r.t, r);
	const days: string[] = [];
	const scores: (number | null)[][] = [];
	const unscored: [number, number][] = [];
	// Hour starts are whole UTC hours, so stepping an hour from w[0] visits every
	// local hour of W, DST included.
	for (let t = w[0]; t < w[1]; t += HOUR_MS) {
		const d = localDay(t);
		let i = days.indexOf(d);
		if (i < 0) {
			i = days.push(d) - 1;
			scores.push(Array<number | null>(24).fill(null));
		}
		const r = byT.get(t);
		const h = localHour(t);
		if (!r || r.cells.length === 0) continue;
		if (base[h].hours < MIN_HOURS_BLOCK) {
			// The autumn DST change runs one local hour twice.
			if (!unscored.some(([di, uh]) => di === i && uh === h)) unscored.push([i, h]);
			continue;
		}
		const one = buildShare([r], t, t + 1);
		const dv = jsd(one.share, base[h].share);
		if (!Number.isNaN(dv)) scores[i][h] = 1 - dv;
	}
	return { days, scores, unscored };
}

export interface UsualPlaces {
	/** Cells holding USUAL_SHARE of the baseline time. */
	size: number;
	/** Of those, cells with any time in W. */
	visited: number;
	/** The biggest cells' share of the baseline, in [0, 1]. */
	top: number[];
	/** Those cells, as the rollup names them: decimal H3 indexes. */
	topCells: string[];
}

export interface UsualCell {
	cell: string;
	/** Share of the baseline time, in [0, 1]. */
	share: number;
	/** Any time in W. */
	visited: boolean;
}

/**
 * Baseline cells by share until USUAL_SHARE is reached, biggest first; null when
 * the baseline holds no time. The one selection behind the usual-places card and
 * the places map, so both count the same cells.
 */
export function usualCells(B: Share, W: Share): UsualCell[] | null {
	let total = 0;
	for (const v of B.values()) total += v;
	if (total <= 0) return null;
	const sorted = [...B].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
	const usual: UsualCell[] = [];
	let acc = 0;
	for (const [cell, v] of sorted) {
		if (acc / total >= USUAL_SHARE) break;
		usual.push({ cell, share: v / total, visited: (W.get(cell) ?? 0) > 0 });
		acc += v;
	}
	return usual;
}

export function usualPlaces(B: Share, W: Share): UsualPlaces | null {
	const usual = usualCells(B, W);
	if (!usual) return null;
	return {
		size: usual.length,
		visited: usual.filter((c) => c.visited).length,
		top: usual.slice(0, 2).map((c) => c.share),
		topCells: usual.slice(0, 2).map((c) => c.cell)
	};
}

export function haversineM(lat1: number, lon1: number, lat2: number, lon2: number): number {
	const r = Math.PI / 180;
	const a =
		Math.sin(((lat2 - lat1) * r) / 2) ** 2 +
		Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lon2 - lon1) * r) / 2) ** 2;
	return 12_742_000 * Math.asin(Math.sqrt(a));
}

export interface Place {
	lon: number;
	lat: number;
	ends: number;
}

/** Greedy clustering in input order: a point joins the first place within radius, else founds one. */
export function clusterPoints(points: [number, number][], radiusM = PLACE_RADIUS_M): Place[] {
	const places: Place[] = [];
	for (const [lon, lat] of points) {
		const hit = places.find((p) => haversineM(p.lat, p.lon, lat, lon) < radiusM);
		if (hit) hit.ends++;
		else places.push({ lon, lat, ends: 1 });
	}
	return places;
}

/** Shown places in the node plot: at most this many, biggest first. */
export const MAX_NODES = 8;

export interface EndNode {
	/** Rank by baseline ends, 0 = biggest. */
	id: number;
	/** Metres east / north of the centroid of the shown nodes, for the plot. */
	x: number;
	y: number;
	/** Where the place is, for the name the viewer gave it. */
	lat: number;
	lon: number;
	/** Baseline starts + ends. */
	ends: number;
	/** Range trips that started and ended here. */
	loops: number;
	/** Range trips with one end here and the other at no shown node. */
	elsewhere: number;
}

export interface TripsBetween {
	/** Node ids, a < b. */
	a: number;
	b: number;
	/** Range trips between the two, either direction. */
	n: number;
}

export interface TripEnds {
	/** Places with at least KNOWN_MIN_ENDS baseline starts+ends. */
	known: number;
	/** W trips whose end lies within the radius of a known place. */
	endsKnown: number;
	tripsW: number;
	/** Biggest places' start+end counts, descending. */
	top: number[];
	nodes: EndNode[];
	/** Only pairs with at least one range trip. */
	edges: TripsBetween[];
	/** Range trips with neither end at a shown node. */
	neither: number;
}

const M_PER_DEG = 111_320;

/** Index of the nearest place within PLACE_RADIUS_M, or -1. */
export function nearestPlace(places: readonly Place[], lon: number, lat: number): number {
	let best = -1;
	let bestD = PLACE_RADIUS_M;
	places.forEach((p, i) => {
		const d = haversineM(p.lat, p.lon, lat, lon);
		if (d < bestD) {
			best = i;
			bestD = d;
		}
	});
	return best;
}

/** Every trip's start and end, in time order. */
export function tripPoints(trips: readonly RoutineTrip[]): [number, number][] {
	return [...trips]
		.sort((a, b) => a.startedAt - b.startedAt)
		.flatMap((t): [number, number][] => [
			[t.startLon, t.startLat],
			[t.endLon, t.endLat]
		]);
}

/** B's trip starts and ends (time order) cluster into places; W's trip ends are tested against them. */
export function tripEnds(tripsW: RoutineTrip[], tripsB: RoutineTrip[]): TripEnds {
	const places = clusterPoints(tripPoints(tripsB));
	const known = places.filter((p) => p.ends >= KNOWN_MIN_ENDS);
	const endsKnown = tripsW.filter((t) => nearestPlace(known, t.endLon, t.endLat) >= 0).length;

	const shown = [...known].sort((a, b) => b.ends - a.ends).slice(0, MAX_NODES);
	const lon0 = shown.reduce((s, p) => s + p.lon, 0) / (shown.length || 1);
	const lat0 = shown.reduce((s, p) => s + p.lat, 0) / (shown.length || 1);
	const kx = Math.cos((lat0 * Math.PI) / 180) * M_PER_DEG;
	const nodes: EndNode[] = shown.map((p, id) => ({
		id,
		x: Math.round((p.lon - lon0) * kx),
		y: Math.round((p.lat - lat0) * M_PER_DEG),
		lat: Math.round(p.lat * 1e5) / 1e5,
		lon: Math.round(p.lon * 1e5) / 1e5,
		ends: p.ends,
		loops: 0,
		elsewhere: 0
	}));
	const pair = new Map<number, number>();
	let neither = 0;
	for (const t of tripsW) {
		const s = nearestPlace(shown, t.startLon, t.startLat);
		const e = nearestPlace(shown, t.endLon, t.endLat);
		if (s < 0 && e < 0) neither++;
		else if (s >= 0 && s === e) nodes[s].loops++;
		else if (s >= 0 && e >= 0) {
			const k = Math.min(s, e) * MAX_NODES + Math.max(s, e);
			pair.set(k, (pair.get(k) ?? 0) + 1);
		} else nodes[Math.max(s, e)].elsewhere++;
	}
	const edges = [...pair].map(([k, n]) => ({
		a: Math.floor(k / MAX_NODES),
		b: k % MAX_NODES,
		n
	}));
	return {
		known: known.length,
		endsKnown,
		tripsW: tripsW.length,
		top: [...places]
			.sort((a, b) => b.ends - a.ends)
			.slice(0, 4)
			.map((p) => p.ends),
		nodes,
		edges,
		neither
	};
}

const utcDay = (t: number) => new Date(t).toISOString().slice(0, 10);

export function lengthBin(km: number): number {
	let i = 0;
	while (i + 1 < LENGTH_BINS_KM.length && km >= LENGTH_BINS_KM[i + 1]) i++;
	return i;
}

export interface TripsVsUsual {
	countW: number;
	/** count(B) / 8; null when the baseline is thin. */
	usualPerWeek: number | null;
	medianKmW: number | null;
	/** Null when the baseline is thin. */
	medianKmB: number | null;
	binsW: number[];
	/** Per week; null when the baseline is thin. */
	binsB: number[] | null;
	/** One [local start hour 0..24, km, local day] per range trip. */
	pointsW: [number, number, string][];
	/** One [local start hour 0..24, km] per baseline trip; null when the baseline is thin. */
	pointsB: [number, number][] | null;
}

/** Smallest km a scatter point carries: the plot's y axis is log, so 0 has no place on it. */
export const MIN_POINT_KM = 0.1;
const pointKm = (t: RoutineTrip) => Math.max(MIN_POINT_KM, Math.round(t.distanceM / 100) / 10);
const hourRound = (h: number) => Math.round(h * 100) / 100;
const utcClock = (t: number) => {
	const d = new Date(t);
	return d.getUTCHours() + d.getUTCMinutes() / 60;
};

export function tripsVsUsual(
	tripsW: RoutineTrip[],
	tripsB: RoutineTrip[],
	thin = false,
	localClock: (t: number) => number = utcClock,
	localDay: (t: number) => string = utcDay
): TripsVsUsual {
	const bins = (ts: RoutineTrip[]) => {
		const h = LENGTH_LABELS.map(() => 0);
		for (const t of ts) h[lengthBin(t.distanceM / 1000)]++;
		return h;
	};
	return {
		countW: tripsW.length,
		usualPerWeek: thin ? null : tripsB.length / B_WEEKS,
		medianKmW: median(tripsW.map((t) => t.distanceM / 1000)),
		medianKmB: thin ? null : median(tripsB.map((t) => t.distanceM / 1000)),
		binsW: bins(tripsW),
		binsB: thin ? null : bins(tripsB).map((v) => v / B_WEEKS),
		pointsW: tripsW.map((t) => [
			hourRound(localClock(t.startedAt)),
			pointKm(t),
			localDay(t.startedAt)
		]),
		pointsB: thin ? null : tripsB.map((t) => [hourRound(localClock(t.startedAt)), pointKm(t)])
	};
}

export interface PulseRoutine {
	routine: RoutineScore & { range: UsualRange | null };
	blocks: BlockScore[];
	hourly: HourlyScores;
	trips: TripsVsUsual;
	/** Null when the baseline is thin: no usual places to test against. */
	ends: TripEnds | null;
	/** True when B has under MIN_HOURS_B logged hours. */
	thin: boolean;
	places: UsualPlaces | null;
}

/**
 * Everything the five tiles show, for the caller's windows: W = the chosen
 * range, B = the 56 days before it. Both are half-open instants, [from, to).
 */
export function computeRoutine(
	rows: HourRow[],
	trips: RoutineTrip[],
	w: [number, number],
	b: [number, number],
	localHour: (t: number) => number,
	localDay: (t: number) => string = utcDay,
	localClock: (t: number) => number = (t) => localHour(t) + new Date(t).getUTCMinutes() / 60
): PulseRoutine {
	const tw = trips.filter((t) => t.startedAt >= w[0] && t.startedAt < w[1]);
	const tb = trips.filter((t) => t.startedAt >= b[0] && t.startedAt < w[0]);
	const bs = buildShare(rows, b[0], b[1]);
	const ws = buildShare(rows, w[0], w[1]);
	const thin = baselineThin(bs.hours);
	// The usual range's 7-day windows sit before the chosen range, whatever its
	// length; the blocks' `possible` follows the same length.
	const spanDays = Math.max(1, Math.round((w[1] - w[0]) / DAY_MS));
	return {
		routine: { ...routineScore(rows, w, b), range: usualRange(rows, w[0]) },
		blocks: blockScores(rows, w, b, localHour, spanDays),
		hourly: hourlyScores(rows, w, b, localHour, localDay),
		trips: tripsVsUsual(tw, tb, thin, localClock, localDay),
		ends: thin ? null : tripEnds(tw, tb),
		thin,
		places: !thin ? usualPlaces(bs.share, ws.share) : null
	};
}
