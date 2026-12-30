/**
 * Live groove: a moving device against its own clock times on this path.
 *
 * liveDelta prices the drive against the road's usual time per 100 m, which is
 * blind to the clock: a bus that leaves three minutes late and then drives as
 * usual reads "on usual" there. A groove is a slot in the minute-of-hour fold
 * where this device's own past traversals of the same path, in
 * the same direction, bunch up. Against a groove the figure is clock against
 * clock: when you were at this point, minus when the groove usually is.
 *
 * Path identity is anchors every ANCHOR_M along the drive so far. A past pass of
 * an anchor is the line between two consecutive km_pruned fixes of the device,
 * at most MAX_SEG_S apart, coming within MATCH_M of it, moving, heading within
 * HEADING_TOL_DEG (direction is not optional: 75 one way vs 31 the other on one
 * corridor). The line, not the fixes: at speed two fixes straddle an anchor with
 * neither near it. A traversal is a pass at anchor 0 followed by passes at later
 * anchors in order, each step within STEP_FACTOR of today's time for it,
 * covering MIN_COVER of the anchors the record could show, MIN_SEEN of all of
 * them, and the latest one. When today's drive began at a departure, a past trip
 * is timed from its own departure too, not from when it was first seen at
 * anchor 0.
 *
 * Grooves are found in the traversals' start minutes and today's start falls
 * into the nearest one; it is not a band centred on today, which would move
 * with a late start and hide it.
 *
 * Ahead of the car the groove's members are followed on, over anchors on the
 * predicted way, by the same matching. Only they are read further: they are all
 * that is drawn there.
 */
import { haversineM } from '$lib/utils/flybyCorridor';
import { bearingDeg } from '$lib/components/insights/cellInspector';

/** Anchor spacing along the drive, metres. */
export const ANCHOR_M = 200;
/** A past line within this of an anchor is a pass of it, metres. */
export const MATCH_M = 25;
/** Heading tolerance of a pass against the anchor's heading, degrees. */
export const HEADING_TOL_DEG = 60;
/** Fixes either side of an anchor its heading is taken over. */
export const HEADING_SPAN = 5;
/** A pass only counts moving above this, km/h: standing scatter has no heading. */
export const PASS_MIN_KMH = 5;
/** Longest time between two fixes read as one line; longer is a gap in the record, seconds. */
export const MAX_SEG_S = 30;
/** Fixes of one anchor closer in time than this are one pass, seconds. */
export const PASS_SPLIT_S = 180;
/** A traversal's step may take this many times today's time for it... */
export const STEP_FACTOR = 3;
/** ...but never less than this, seconds. */
export const STEP_MIN_S = 120;
/** Share of the observable anchors a traversal must pass. */
export const MIN_COVER = 0.8;
/** Share of all anchors it must pass, gaps or not: a path mostly unrecorded has no identity. */
export const MIN_SEEN = 0.5;
/** Half-width of a groove in the minute-of-hour fold, seconds. */
export const GROOVE_HALF_S = 4 * 60;
/** Traversals a groove needs to count as established. */
export const MIN_GROOVE_N = 5;
/** A groove must be this many times as dense as the traversals spread evenly over the hour. */
export const GROOVE_CONTRAST = 3;
/** Farthest a start may lie from a groove's centre and still fall into it, seconds. */
export const CAPTURE_MAX_S = 10 * 60;
/** Most anchors one request matches; a longer drive is thinned evenly, ends kept. */
export const MAX_ANCHORS = 150;
/** Most anchors ahead one request matches. */
export const MAX_AHEAD_ANCHORS = 100;
/** Newest groove members followed ahead: what bounds that read, and enough for its shape. */
export const MAX_AHEAD_MEMBERS = 200;
const HOUR_S = 3600;
export const M_PER_DEG = 111_320;

export interface Fix {
	/** Epoch ms. */
	t: number;
	lon: number;
	lat: number;
}

export interface Anchor {
	/** Metres along the drive from anchor 0. */
	m: number;
	t: number;
	lon: number;
	lat: number;
	/** Heading, degrees clockwise from north. */
	h: number;
}

/**
 * Anchors every `spacingM` along the fixes. Leading fixes within MATCH_M of the
 * first are dropped first: standing scatter before a departure would add metres
 * and a heading that no past pass shares, and anchor 0 is the departure from
 * that disc. An anchor is emitted only once HEADING_SPAN fixes follow it, so a
 * live drive's anchors do not change as fixes arrive.
 */
export function anchorsFrom(fixes: readonly Fix[], spacingM = ANCHOR_M): Anchor[] {
	if (!fixes.length) return [];
	let s = 0;
	while (
		s + 1 < fixes.length &&
		haversineM(fixes[0].lon, fixes[0].lat, fixes[s + 1].lon, fixes[s + 1].lat) <= MATCH_M
	)
		s++;
	const f = fixes.slice(s);
	const out: Anchor[] = [];
	let cum = 0;
	let next = 0;
	for (let i = 0; i < f.length; i++) {
		if (i > 0) cum += haversineM(f[i - 1].lon, f[i - 1].lat, f[i].lon, f[i].lat);
		if (cum < next) continue;
		if (i + HEADING_SPAN >= f.length) break;
		const a = f[Math.max(0, i - HEADING_SPAN)];
		const b = f[i + HEADING_SPAN];
		out.push({
			m: cum,
			t: f[i].t,
			lon: f[i].lon,
			lat: f[i].lat,
			h: bearingDeg(a.lat, a.lon, b.lat, b.lon)
		});
		next += spacingM;
	}
	return out;
}

/** One km_pruned fix as read: time (epoch ms), position, speed. */
export interface RecordFix extends Fix {
	kmh: number;
	/** The stretch of the record it was read in: between two stretches lie fixes not read. */
	w?: number;
}

/** One pass of an anchor: anchor index, time there (epoch ms, interpolated), distance (m). */
export interface PassRow {
	i: number;
	t: number;
	d: number;
}

/**
 * Where the lines between consecutive fixes pass the anchors. `fixes` ascend by
 * time and hold every fix of the device between any two at most MAX_SEG_S apart:
 * a fix left out would join its neighbours by a line never driven.
 */
export function passRows(anchors: readonly Anchor[], fixes: readonly RecordFix[]): PassRow[] {
	const padLat = MATCH_M / M_PER_DEG;
	// Sorted by latitude: a line then visits only the anchors in its band.
	const at = anchors
		.map((a, i) => {
			const kx = M_PER_DEG * Math.cos((a.lat * Math.PI) / 180);
			return { ...a, i, kx, padLon: MATCH_M / kx };
		})
		.sort((a, b) => a.lat - b.lat);
	const lats = at.map((a) => a.lat);
	const out: PassRow[] = [];
	for (let k = 1; k < fixes.length; k++) {
		const p = fixes[k - 1];
		const q = fixes[k];
		const dt = (q.t - p.t) / 1000;
		if (!(dt > 0) || dt > MAX_SEG_S) continue;
		const west = Math.min(p.lon, q.lon);
		const east = Math.max(p.lon, q.lon);
		const south = Math.min(p.lat, q.lat);
		const north = Math.max(p.lat, q.lat);
		let h: number | null = null;
		for (let j = above(lats, south - padLat, itself); j < at.length; j++) {
			const a = at[j];
			// The box first: nearly every line is nowhere near nearly every anchor.
			if (a.lat > north + padLat) break;
			if (a.lon < west - a.padLon || a.lon > east + a.padLon) continue;
			const sx = (q.lon - p.lon) * a.kx;
			const sy = (q.lat - p.lat) * M_PER_DEG;
			const len2 = sx * sx + sy * sy;
			if ((Math.sqrt(len2) / dt) * 3.6 <= PASS_MIN_KMH) break;
			h ??= bearingDeg(p.lat, p.lon, q.lat, q.lon);
			if (Math.abs(((h - a.h + 540) % 360) - 180) >= HEADING_TOL_DEG) continue;
			const ax = (a.lon - p.lon) * a.kx;
			const ay = (a.lat - p.lat) * M_PER_DEG;
			const u = Math.max(0, Math.min(1, (ax * sx + ay * sy) / len2));
			const d = Math.hypot(ax - u * sx, ay - u * sy);
			if (d <= MATCH_M) out.push({ i: a.i, t: p.t + u * (q.t - p.t), d });
		}
	}
	return out;
}

/**
 * Pass times per anchor, ascending. Fixes of one anchor less than PASS_SPLIT_S
 * apart are one pass, timed at its closest fix to the anchor: the time the
 * device was at the anchor, as today's anchor time is.
 */
export function passTimes(rows: readonly PassRow[], nAnchors: number): number[][] {
	const by: PassRow[][] = Array.from({ length: nAnchors }, () => []);
	for (const r of rows) if (r.i >= 0 && r.i < nAnchors) by[r.i].push(r);
	return by.map((rs) => {
		rs.sort((a, b) => a.t - b.t);
		const out: number[] = [];
		let best: PassRow | null = null;
		let last = -Infinity;
		for (const r of rs) {
			if (r.t - last > PASS_SPLIT_S * 1000) {
				if (best) out.push(best.t);
				best = r;
			} else if (r.d < best!.d) best = r;
			last = r.t;
		}
		if (best) out.push(best.t);
		return out;
	});
}

export interface Traversal {
	/** Pass time at anchor 0, or the departure from it, epoch ms. */
	start: number;
	/** Seconds from the start to each anchor; null where it was not passed. */
	el: (number | null)[];
}

/** First index with a key above `v` in a list ascending by it. */
function above<T>(list: readonly T[], v: number, key: (x: T) => number): number {
	let lo = 0;
	let hi = list.length;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (key(list[mid]) <= v) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}

const itself = (t: number) => t;
const fixT = (f: RecordFix) => f.t;

/**
 * Whether the record stops for more than MAX_SEG_S somewhere between `a` and
 * `b`. Only within a stretch read whole: time not read is not a gap.
 */
function gapBetween(record: readonly RecordFix[], a: number, b: number): boolean {
	for (let k = Math.max(1, above(record, a, fixT)); k < record.length; k++) {
		if (record[k - 1].t >= b) break;
		const [p, q] = [record[k - 1], record[k]];
		if (p.w === q.w && q.t - p.t > MAX_SEG_S * 1000) return true;
	}
	return false;
}

/** Missed anchors lying in a gap of the record: nothing could have shown them passed. */
function unobserved(
	el: readonly (number | null)[],
	t0: number,
	record: readonly RecordFix[]
): number {
	let n = 0;
	let prev = 0;
	for (let i = 1; i < el.length; i++) {
		const e = el[i];
		if (e === null) continue;
		if (i - prev > 1 && gapBetween(record, t0 + el[prev]! * 1000, t0 + e * 1000)) n += i - prev - 1;
		prev = i;
	}
	return n;
}

/**
 * When a trip that stood between `a` and `b` within ANCHOR_M of `at` set off:
 * its first moving fix after the last such standing one, at the latest `b`. `a`
 * when it did not stand there. A stand further on (`b` can be far off when
 * anchors were missed) is a stop on the way, not the departure.
 */
function departureAfter(record: readonly RecordFix[], at: Anchor, a: number, b: number): number {
	let stood = false;
	let k = above(record, a, fixT);
	let go = b;
	for (; k < record.length && record[k].t < b; k++) {
		const f = record[k];
		if (f.kmh >= PASS_MIN_KMH) {
			if (stood && go === b) go = f.t;
		} else if (haversineM(at.lon, at.lat, f.lon, f.lat) <= ANCHOR_M) {
			stood = true;
			go = b;
		}
	}
	return stood ? go : a;
}

/** Longest a traversal may take from anchor `from` to the next one it passes, `to`, seconds. */
function stepLimitS(anchors: readonly Anchor[], from: number, to: number): number {
	return Math.max(STEP_FACTOR * ((anchors[to].t - anchors[from].t) / 1000), STEP_MIN_S);
}

/**
 * Longest a whole traversal can take, seconds: every anchor passed, each step at
 * its limit. A missed anchor's one wider step is never more than the two it spans.
 */
export function spanLimitS(anchors: readonly Anchor[]): number {
	let s = 0;
	for (let i = 1; i < anchors.length; i++) s += stepLimitS(anchors, i - 1, i);
	return s;
}

/**
 * Past traversals of the anchors in order. From each pass at anchor 0, the
 * next pass at each later anchor after the last one reached, within
 * STEP_FACTOR × today's seconds since that anchor (at least STEP_MIN_S): a
 * missed anchor widens the next step instead of breaking the chain. Kept when
 * it reaches the last anchor, passes MIN_COVER of those not lost to a gap in
 * `record`, and MIN_SEEN of all of them. `departed` (today's drive began at a departure) times a trip that
 * stood before its next anchor from when it set off, so that two waits of
 * different length before the same departure are not two start times.
 */
export function traversals(
	anchors: readonly Anchor[],
	passes: readonly number[][],
	record: readonly RecordFix[] = [],
	departed = false
): Traversal[] {
	const n = anchors.length;
	if (n < 2) return [];
	const out: Traversal[] = [];
	for (const t0 of passes[0] ?? []) {
		const el: (number | null)[] = [0];
		let cur = t0;
		let lastI = 0;
		for (let i = 1; i < n; i++) {
			const lst = passes[i] ?? [];
			const j = above(lst, cur, itself);
			if (j < lst.length && (lst[j] - cur) / 1000 <= stepLimitS(anchors, lastI, i)) {
				cur = lst[j];
				lastI = i;
				el.push((cur - t0) / 1000);
			} else el.push(null);
		}
		const hit = el.filter((e) => e !== null).length;
		if (el[n - 1] === null || hit < MIN_SEEN * n) continue;
		if (hit < MIN_COVER * (n - unobserved(el, t0, record))) continue;
		const next = el.findIndex((e, i) => i > 0 && e !== null);
		const start = departed ? departureAfter(record, anchors[0], t0, t0 + el[next]! * 1000) : t0;
		// Two passes of anchor 0 during one wait set off once.
		if (out.length && out[out.length - 1].start === start) continue;
		const waited = (start - t0) / 1000;
		out.push({ start, el: el.map((e, i) => (e === null ? null : i ? e - waited : 0)) });
	}
	return out;
}

/** Seconds into the hour of an epoch ms (UTC: the minute-of-hour is the same in whole-hour zones). */
export function secOfHour(t: number): number {
	return (((t / 1000) % HOUR_S) + HOUR_S) % HOUR_S;
}

/** a − b on the hour's circle, in (−HOUR_S/2, HOUR_S/2]. */
export function circDiff(a: number, b: number): number {
	const d = (((a - b) % HOUR_S) + HOUR_S) % HOUR_S;
	return d > HOUR_S / 2 ? d - HOUR_S : d;
}

/** Median of a non-empty list. */
function median(v: readonly number[]): number {
	const s = [...v].sort((a, b) => a - b);
	const m = s.length >> 1;
	return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Quantile of an ascending list by the exclusive method (Python
 * statistics.quantiles' default), clamped to the ends; n ≥ 2.
 */
export function quantile(s: readonly number[], p: number): number {
	const n = s.length;
	const pos = (n + 1) * p;
	const j = Math.min(Math.max(Math.floor(pos), 1), n - 1);
	return s[j - 1] + (s[j] - s[j - 1]) * Math.min(Math.max(pos - j, 0), 1);
}

/** Quartiles by quantile's method; n ≥ 2. */
export function quartiles(v: readonly number[]): [number, number, number] {
	const s = [...v].sort((a, b) => a - b);
	return [quantile(s, 0.25), median(s), quantile(s, 0.75)];
}

export interface Groove {
	/** Centre: seconds into the hour (circular median of its members' starts). */
	centreS: number;
	/** Indices of its traversals in the list given. */
	members: number[];
}

/**
 * Established grooves in start times (epoch ms). Greedy peaks: the start with
 * the most others within GROOVE_HALF_S becomes a groove, centred on the
 * circular median of those, which leave the pool; repeat. A peak counts when it
 * holds MIN_GROOVE_N traversals and GROOVE_CONTRAST times what an even spread
 * over the hour would put in its window: a device that starts at any minute
 * has no groove, however many traversals it has. The even spread is of the
 * traversals not yet in a groove, not of all of them: a device with several
 * regular slots (a half-hourly train) would otherwise need its second slot to
 * hold GROOVE_CONTRAST times its share of the first slot's traversals too, and
 * that slot would flip in and out of being a groove between requests.
 */
export function findGrooves(starts: readonly number[]): Groove[] {
	const m = starts.map(secOfHour);
	const pool = new Set(m.map((_, i) => i));
	const out: Groove[] = [];
	const within = (c: number) =>
		[...pool].filter((j) => Math.abs(circDiff(m[j], c)) <= GROOVE_HALF_S);
	while (pool.size) {
		let peak: number[] = [];
		for (const i of pool) {
			const w = within(m[i]);
			if (w.length > peak.length) peak = w;
		}
		const evenRate = (pool.size * 2 * GROOVE_HALF_S) / HOUR_S;
		if (peak.length < MIN_GROOVE_N || peak.length < GROOVE_CONTRAST * evenRate) break;
		// Centre on the members' median, then take the members of the centred window.
		const ref = m[peak[0]];
		const centreS = (ref + median(peak.map((j) => circDiff(m[j], ref))) + HOUR_S) % HOUR_S;
		const members = within(centreS);
		if (members.length < MIN_GROOVE_N) break;
		for (const j of members) pool.delete(j);
		out.push({ centreS, members });
	}
	return out.sort((a, b) => a.centreS - b.centreS);
}

/**
 * The groove today's start falls into: the nearest by circular distance whose
 * captureLimit holds it. null when none does.
 */
export function captureGroove(
	grooves: readonly Groove[],
	startT: number
): { groove: Groove; offsetS: number; limitS: number } | null {
	const s = secOfHour(startT);
	let best: { groove: Groove; offsetS: number; limitS: number } | null = null;
	for (const g of grooves) {
		const offsetS = circDiff(s, g.centreS);
		const limitS = captureLimit(grooves, g);
		if (Math.abs(offsetS) > limitS) continue;
		if (!best || Math.abs(offsetS) < Math.abs(best.offsetS)) best = { groove: g, offsetS, limitS };
	}
	return best;
}

/** Half the gap to the nearest other groove, at most CAPTURE_MAX_S. */
export function captureLimit(grooves: readonly Groove[], g: Groove): number {
	let lim = CAPTURE_MAX_S;
	for (const o of grooves)
		if (o !== g) lim = Math.min(lim, Math.abs(circDiff(o.centreS, g.centreS)) / 2);
	return lim;
}

export interface GroovePoint {
	/** Metres along the drive, and today's time here (epoch ms). */
	m: number;
	t: number;
	/** The groove's clock here, seconds after its centre minute: median, IQR, p10–p90. */
	medS: number;
	q1S: number;
	q3S: number;
	p10S: number;
	p90S: number;
	n: number;
	/** Today's clock here minus the groove's median; + is late. */
	delayS: number;
}

/**
 * Today's clock at epoch ms `t`, seconds after the groove's centre minute: the
 * first anchor's offset from the centre (folded once, into (−30, +30] min) plus
 * the seconds elapsed since it. Folding `t` itself would wrap a drive that is
 * more than half an hour past the centre.
 */
export function clockAt(t: number, firstT: number, centreS: number): number {
	return circDiff(secOfHour(firstT), centreS) + (t - firstT) / 1000;
}

/**
 * The groove's clock along the anchors and today's against it. A member's clock
 * at anchor i is its start's offset from the groove centre plus its elapsed
 * seconds; today's is the same from today's start, so a late departure counts.
 * Anchors with fewer than MIN_GROOVE_N member passes are left out.
 */
export function grooveProfile(
	anchors: readonly Anchor[],
	trav: readonly Traversal[],
	g: Groove
): GroovePoint[] {
	const out: GroovePoint[] = [];
	if (!anchors.length) return out;
	const off = (t: number) => circDiff(secOfHour(t), g.centreS);
	for (let i = 0; i < anchors.length; i++) {
		const v: number[] = [];
		for (const k of g.members) {
			const e = trav[k].el[i];
			if (e !== null) v.push(off(trav[k].start) + e);
		}
		if (v.length < MIN_GROOVE_N) continue;
		v.sort((a, b) => a - b);
		const [q1S, medS, q3S] = quartiles(v);
		const mine = clockAt(anchors[i].t, anchors[0].t, g.centreS);
		out.push({
			m: anchors[i].m,
			t: anchors[i].t,
			medS,
			q1S,
			q3S,
			p10S: quantile(v, 0.1),
			p90S: quantile(v, 0.9),
			n: v.length,
			delayS: mine - medS
		});
	}
	return out;
}

/** At most `max` anchors: evenly spaced by index, first and last kept. */
export function thinAnchors(anchors: readonly Anchor[], max = MAX_ANCHORS): Anchor[] {
	if (anchors.length <= max) return [...anchors];
	const out: Anchor[] = [];
	for (let k = 0; k < max; k++)
		out.push(anchors[Math.round((k * (anchors.length - 1)) / (max - 1))]);
	return out;
}

/** Why there is no groove figure. */
export type NoGroove = 'short' | 'few-traversals' | 'no-groove' | 'outside';

export interface GrooveResult {
	anchors: number;
	traversals: number;
	/** Established grooves: centre in minutes into the hour, traversals in it. */
	grooves: { minute: number; n: number }[];
	/** The groove today's start fell into; null with `reason`. */
	groove: { minute: number; n: number; offsetS: number; captureS: number } | null;
	reason: NoGroove | null;
	points: GroovePoint[];
	/** Each member traversal's clock at the points, s after the centre minute (whole s); null where missed. */
	tracks: (number | null)[][];
	/** The groove further on, at the anchors ahead that enough members reached. */
	ahead?: AheadPoint[];
}

/** The groove's clock at one anchor ahead: as GroovePoint's, without a today. */
export interface AheadPoint {
	/** The anchor's metres. */
	m: number;
	q1S: number;
	medS: number;
	q3S: number;
	/** The members' clocks there, s after the centre minute (whole s). */
	vals: number[];
}

/**
 * The whole figure from the anchors, their pass rows and the record they were
 * found in, and the traversals of the groove today fell into (empty without one).
 */
export function grooveMatch(
	anchors: readonly Anchor[],
	rows: readonly PassRow[],
	record: readonly RecordFix[] = [],
	departed = false
): { result: GrooveResult; members: Traversal[] } {
	const base = { anchors: anchors.length, grooves: [], groove: null, points: [], tracks: [] };
	const none = (traversals: number, reason: NoGroove, grooves: GrooveResult['grooves'] = []) => ({
		result: { ...base, traversals, grooves, reason },
		members: []
	});
	if (anchors.length < 2) return none(0, 'short');
	const trav = traversals(anchors, passTimes(rows, anchors.length), record, departed);
	if (trav.length < MIN_GROOVE_N) return none(trav.length, 'few-traversals');
	const gs = findGrooves(trav.map((t) => t.start));
	const grooves = gs.map((g) => ({ minute: g.centreS / 60, n: g.members.length }));
	const cap = captureGroove(gs, anchors[0].t);
	if (!cap) return none(trav.length, gs.length ? 'outside' : 'no-groove', grooves);
	const points = grooveProfile(anchors, trav, cap.groove);
	const result: GrooveResult = {
		anchors: anchors.length,
		traversals: trav.length,
		grooves,
		groove: {
			minute: cap.groove.centreS / 60,
			n: cap.groove.members.length,
			offsetS: cap.offsetS,
			captureS: cap.limitS
		},
		reason: null,
		points,
		tracks: memberTracks(anchors, trav, cap.groove, points)
	};
	return { result, members: cap.groove.members.map((k) => trav[k]) };
}

export function grooveFor(...args: Parameters<typeof grooveMatch>): GrooveResult {
	return grooveMatch(...args).result;
}

/** Each member's clock at the profile's points, whole seconds after the groove's centre. */
function memberTracks(
	anchors: readonly Anchor[],
	trav: readonly Traversal[],
	g: Groove,
	points: readonly GroovePoint[]
): (number | null)[][] {
	const idx = points.map((p) => anchors.findIndex((a) => a.t === p.t));
	return g.members.map((k) => {
		const off = circDiff(secOfHour(trav[k].start), g.centreS);
		return idx.map((i) => {
			const e = trav[k].el[i];
			return e === null ? null : Math.round(off + e);
		});
	});
}

/**
 * Anchors on the way ahead, every ANCHOR_M from `from` (at `fromKm` of the
 * caller's distance axis) to `toKm` and one at the end, with the time the device
 * is expected there. `place` and `timeAt` answer on that axis; the way ends
 * where either does not.
 */
export function aheadAnchors(
	from: Anchor,
	fromKm: number,
	toKm: number,
	place: (km: number) => [number, number] | undefined,
	timeAt: (km: number) => number | null
): (Anchor & { km: number })[] {
	const out: (Anchor & { km: number })[] = [];
	const step = ANCHOR_M / 1000;
	let t = from.t;
	for (let k = 1; ; k++) {
		let km = fromKm + k * step;
		// The last stretch gets an anchor of its own unless it is a stub.
		if (km > toKm) {
			if (toKm - (km - step) < step / 4) break;
			km = toKm;
		}
		const at = place(km);
		const a = place(Math.max(fromKm, km - step / 4));
		const b = place(Math.min(toKm, km + step / 4));
		const due = timeAt(km);
		if (!at || !a || !b || due === null) break;
		t = Math.max(t, due);
		out.push({
			km,
			m: from.m + (km - fromKm) * 1000,
			t,
			lon: at[0],
			lat: at[1],
			h: bearingDeg(a[1], a[0], b[1], b[0])
		});
		if (km >= toKm) break;
	}
	return out;
}

/** When a member passed the last driven anchor, epoch ms. */
const leftAt = (trav: Traversal) => trav.start + trav.el[trav.el.length - 1]! * 1000;

/** How long past the last driven anchor a member is followed, seconds: as one step over the whole way. */
function aheadLimitS(anchors: readonly Anchor[], ahead: readonly Anchor[]): number {
	const due = (ahead[ahead.length - 1].t - anchors[anchors.length - 1].t) / 1000;
	return Math.max(STEP_FACTOR * due, STEP_MIN_S);
}

/** The stretch of the record each followed member needs, epoch ms, a line's length beyond both ends. */
export function aheadWindows(
	anchors: readonly Anchor[],
	ahead: readonly Anchor[],
	members: readonly Traversal[]
): [number, number][] {
	if (!ahead.length) return [];
	const pad = MAX_SEG_S * 1000;
	const limit = aheadLimitS(anchors, ahead) * 1000;
	return members.slice(-MAX_AHEAD_MEMBERS).map((t) => [leftAt(t) - pad, leftAt(t) + limit + pad]);
}

/**
 * The groove at the anchors ahead. Each member goes on from the last driven
 * anchor step by step, as traversals do: a missed anchor widens the next step.
 * One that ended or turned off passes no more of them. No count of misses drops
 * one: GPS on a train lies beyond MATCH_M for kilometres and comes back. The
 * profile ends at the first anchor fewer than MIN_GROOVE_N reach.
 * `record` ascends and holds every fix of aheadWindows.
 */
export function aheadProfile(
	anchors: readonly Anchor[],
	ahead: readonly Anchor[],
	members: readonly Traversal[],
	centreS: number,
	record: readonly RecordFix[]
): AheadPoint[] {
	if (!anchors.length || !ahead.length) return [];
	const way = [anchors[anchors.length - 1], ...ahead];
	const windows = aheadWindows(anchors, ahead, members);
	const vals: number[][] = ahead.map(() => []);
	members.slice(-MAX_AHEAD_MEMBERS).forEach((m, k) => {
		const [lo, hi] = windows[k];
		const own = record.slice(above(record, lo, fixT), above(record, hi, fixT));
		const times = passTimes(passRows(ahead, own), ahead.length);
		const off = circDiff(secOfHour(m.start), centreS);
		let cur = leftAt(m);
		let lastI = 0;
		for (let i = 1; i < way.length; i++) {
			const lst = times[i - 1];
			const j = above(lst, cur, itself);
			if (j >= lst.length || (lst[j] - cur) / 1000 > stepLimitS(way, lastI, i)) continue;
			cur = lst[j];
			lastI = i;
			vals[i - 1].push(off + (cur - m.start) / 1000);
		}
	});
	const out: AheadPoint[] = [];
	for (let i = 0; i < ahead.length; i++) {
		if (vals[i].length < MIN_GROOVE_N) break;
		const [q1S, medS, q3S] = quartiles(vals[i]);
		out.push({ m: ahead[i].m, q1S, medS, q3S, vals: vals[i].map(Math.round) });
	}
	return out;
}

/**
 * Whether to ask again: a new driven anchor, or a way ahead that ends further
 * on than the one last asked for. `toKm` and `askedToKm` are where the way
 * ended then and now, -Infinity without one.
 */
export function askAgain(n: number, askedN: number, toKm: number, askedToKm: number): boolean {
	return n !== askedN || toKm > askedToKm + ANCHOR_M / 1000;
}

/** Narrowest kernel the spectrum smooths member clocks with, seconds. */
export const KDE_MIN_H_S = 3;

/**
 * Gaussian kernel density of `vals` at each of `ys`, per second, integrating
 * to 1. Bandwidth by Silverman's rule of thumb, 0.9 · min(sd, IQR / 1.34) ·
 * n^(−1/5), at least KDE_MIN_H_S: a tight groove stays a sharp, high peak and
 * a loose one spreads low and wide.
 */
export function kde(vals: readonly number[], ys: readonly number[]): number[] {
	const n = vals.length;
	if (!n) return ys.map(() => 0);
	const s = [...vals].sort((a, b) => a - b);
	const mean = s.reduce((a, b) => a + b, 0) / n;
	const sd = Math.sqrt(s.reduce((a, v) => a + (v - mean) ** 2, 0) / Math.max(1, n - 1));
	const iqr = n >= 2 ? quantile(s, 0.75) - quantile(s, 0.25) : 0;
	const sigma = iqr > 0 ? Math.min(sd, iqr / 1.34) : sd;
	const h = Math.max(KDE_MIN_H_S, 0.9 * sigma * n ** -0.2);
	const c = 1 / (n * h * Math.sqrt(2 * Math.PI));
	return ys.map((y) => {
		let d = 0;
		for (const v of s) d += Math.exp(-0.5 * ((y - v) / h) ** 2);
		return d * c;
	});
}
