/**
 * Assembles the corridor the fly-by flies, for a device that is simply moving.
 *
 * The x-axis is the distance the device has driven, read from its own feed
 * (feedDistance.ts). The geometry priced is [where the device has been] ++
 * [where predict-path says it is going], posted to /api/route-stats, the same
 * endpoint the route-analysis page uses; the response is measured along that
 * polyline and is laid onto the axis by a piecewise-linear map built from the
 * posted vertices (a trail vertex is its fix's x, a predicted vertex is the
 * newest fix's x plus the path length from the device). Columns are laid on a
 * fixed 20 m lattice of the axis, so a rebuild does not shift the history
 * already on screen, and the cursor is never placed by the geometry at all.
 *
 * Rebuild is gated on movement, not on a timer: REFRESH_M of travel is one POST,
 * which at motorway speed is a request every few seconds and at a standstill is
 * none at all.
 */
import {
	buildCorridor,
	DEFAULT_COL_M,
	sectionsFromProfile,
	type Corridor,
	type Section
} from '$lib/components/insights/flyby';
import { routeHasExtent } from '$lib/utils/routeGeometry';
import type { SpeedPositionRow } from '$lib/components/insights/routeChart';

const EARTH_R = 6_371_000;
/** Movement that triggers a rebuild of the corridor. */
export const REFRESH_M = 250;
/**
 * Distance from the corridor ahead past which the corridor is taken to be the
 * wrong road.
 *
 * Replaying a recorded 82 km journey through this loop, the distance to the
 * corridor sits at p50 9 m and p90 16-20 m, so anything past ~60 m is not GPS
 * scatter: it is the predicted path having committed to another branch, or a
 * straight chord across a fix gap.
 */
export const OFF_CORRIDOR_M = 60;
/**
 * A corridor with less than this ahead is priced again as soon as the prediction
 * reaches REFRESH_M further, m: the strip shows 1 km ahead.
 */
export const SHORT_AHEAD_M = 1500;
/** Least time between two rebuilds forced by leaving the corridor, so a device that is
 * genuinely nowhere near any corridor (or is reversing) cannot rebuild on every fix. */
export const OFF_CORRIDOR_COOLDOWN_MS = 10_000;
/** Vertices this far behind the device on the axis still count as ahead of it, m. */
export const AHEAD_BACK_M = 25;

/**
 * How far the predicted path may start from the device before it is disowned.
 *
 * `futurePathData` is one global store with no device on it, so whatever was
 * predicted last is what a rebuild reads: switch device in the picker and the
 * corridor becomes a chord from here to the other device's forward path. Legally
 * the gap is at most `future_path.js`'s MIN_MOVE_M (50 m) of throttle plus one
 * REFRESH_M of travel, so 500 m never fires in normal running.
 */
export const MAX_PREDICTION_GAP_M = 500;

export type RebuildReason = 'first' | 'moved' | 'off-corridor' | 'past-end';

/**
 * Whether this fix should rebuild the corridor, and what asked for it.
 *
 * Movement is the usual trigger. The other two are about the prediction: the
 * corridor ahead of the device is a prediction, and one that took the other
 * branch at a fork is not a corridor the device is on at all; one the device
 * has outrun prices nothing beyond it.
 */
export function rebuildReason(o: {
	hasCorridor: boolean;
	/** Axis distance since the last build, km. */
	movedKm: number;
	/** Distance to the corridor ahead of the device; null when there is none. */
	offM: number | null;
	sinceForcedMs: number;
	/** The device's x is past the end of a corridor that had a prediction in it. */
	pastEnd: boolean;
}): RebuildReason | null {
	if (!o.hasCorridor) return 'first';
	if (o.movedKm * 1000 >= REFRESH_M) return 'moved';
	if (o.offM != null && o.offM > OFF_CORRIDOR_M && o.sinceForcedMs >= OFF_CORRIDOR_COOLDOWN_MS)
		return 'off-corridor';
	if (o.pastEnd && o.sinceForcedMs >= OFF_CORRIDOR_COOLDOWN_MS) return 'past-end';
	return null;
}
/** How much of the device's own past to keep on the chart. */
export const TRAIL_KM = 6;
/** Minimum spacing of the coords posted: finer than this buys no extra cells. */
export const COORD_STEP_M = 15;
/**
 * Shortest corridor worth drawing, km.
 *
 * columnCountAt floors at one column, so a device that has barely moved yields a
 * single column stretched across the whole canvas: one cell's distribution drawn
 * as if it were a route. Ten columns at DEFAULT_COL_M is the point where the
 * chart starts carrying shape rather than one colour per speed band.
 */
export const MIN_CORRIDOR_KM = 0.2;

/** Distance driven from a trail's first fix to its last, km. */
export function drivenKm(trail: readonly { km: number }[]): number {
	return trail.length ? trail[trail.length - 1].km - trail[0].km : 0;
}

export interface Fix {
	lon: number;
	lat: number;
	kmh: number;
	/** Fix time, epoch ms. */
	t: number;
	/** Distance driven on the feed's axis, km (feedDistance.ts). */
	x: number;
}

export interface FlyByState {
	corridor: Corridor | null;
	sections: Section[];
	/** The newest fix's x, km on the axis. */
	positionKm: number;
	speedKmh: number;
	/**
	 * The device's own fixes, oldest first: km is the fix's x on the axis, t its
	 * fix time (epoch ms), lon/lat as reported. Held by the engine per fix, not by
	 * a rebuild, so it is as new as the feed.
	 */
	trail: { km: number; kmh: number; t: number; lon: number; lat: number }[];
	/** Where the prediction begins on the axis, km; null when the corridor has none. */
	predictionFromKm: number | null;
	cellsMatched: number;
	cellsTotal: number;
	error: string | null;
	/** The posted geometry, and each vertex's axis position in metres (corridor.originKm and past). */
	coords: [number, number][];
	cumM: number[];
	/**
	 * predict-path's speed on the hop from each vertex of `coords` to the next,
	 * km/h, from the prediction this corridor was built on. null on the trail and
	 * at the last vertex; empty when the corridor has no prediction in it.
	 */
	predictedKmh: (number | null)[];
	/** route-stats' priced positions, cum_km on the axis, and the edges their CDFs are sampled at. */
	positions: SpeedPositionRow[];
	edges: number[];
	/** Present when the request asked for `accel`. */
	accelEdges: number[] | null;
}

export function emptyState(): FlyByState {
	return {
		corridor: null,
		sections: [],
		positionKm: 0,
		speedKmh: 0,
		trail: [],
		predictionFromKm: null,
		cellsMatched: 0,
		cellsTotal: 0,
		error: null,
		coords: [],
		cumM: [],
		predictedKmh: [],
		positions: [],
		edges: [],
		accelEdges: null
	};
}

export function haversineM(lon1: number, lat1: number, lon2: number, lat2: number): number {
	const p = Math.PI / 180;
	const a =
		Math.sin(((lat2 - lat1) * p) / 2) ** 2 +
		Math.cos(lat1 * p) * Math.cos(lat2 * p) * Math.sin(((lon2 - lon1) * p) / 2) ** 2;
	return 2 * EARTH_R * Math.asin(Math.sqrt(a));
}

/** Cumulative metres along a coords list, same length as the list. */
export function cumulativeM(coords: [number, number][]): number[] {
	const out = new Array<number>(coords.length).fill(0);
	for (let i = 1; i < coords.length; i++)
		out[i] =
			out[i - 1] + haversineM(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]);
	return out;
}

/**
 * Distance from a position to the corridor ahead of the device, metres: the
 * nearest vertex whose axis position is at or past x (less AHEAD_BACK_M of slack).
 * Null when no vertex is ahead, which is a corridor with no prediction in it.
 *
 * Judged on the axis, not on a search of the geometry: a device reversing or
 * turning on the spot has a position that doubles back, its x does not.
 */
export function offAheadM(
	coords: readonly [number, number][],
	cumM: readonly number[],
	xKm: number,
	lon: number,
	lat: number,
	backM = AHEAD_BACK_M
): number | null {
	const from = xKm * 1000 - backM;
	let best: number | null = null;
	for (let i = 0; i < coords.length; i++) {
		if (cumM[i] < from) continue;
		const d = haversineM(coords[i][0], coords[i][1], lon, lat);
		if (best === null || d < best) best = d;
	}
	return best;
}

/**
 * Indices of the coords that survive thinning at `stepM`, first and last kept.
 *
 * Indices rather than points, because a caller thinning a recorded track has a
 * timestamp and a speed per fix to carry along, and re-deriving which ones
 * survived by matching coordinates back is how the two lists drift apart.
 */
export function decimateIdx(coords: [number, number][], stepM = COORD_STEP_M): number[] {
	if (coords.length < 3) return coords.map((_, i) => i);
	const out = [0];
	for (let i = 1; i < coords.length - 1; i++) {
		const last = coords[out[out.length - 1]];
		if (haversineM(last[0], last[1], coords[i][0], coords[i][1]) >= stepM) out.push(i);
	}
	out.push(coords.length - 1);
	return out;
}

/** Drop coords closer together than `stepM`, keeping the first and the last. */
export function decimate(coords: [number, number][], stepM = COORD_STEP_M): [number, number][] {
	return decimateIdx(coords, stepM).map((i) => coords[i]);
}

/**
 * The predicted path from the device onward, or nothing if it does not start
 * where the device is.
 *
 * A prediction belonging to another device, or one left over from before a jump,
 * would otherwise be joined to the trail and the corridor would count a chord
 * across everything in between as route.
 *
 * The prediction is computed from a position up to MIN_MOVE_M + REFRESH_M behind
 * the device, so its first points lie behind it. Joined as they are, the
 * corridor runs back to them and forward again; route-stats keeps only history
 * within 90 degrees of the route's bearing (bp_route_stats.py), so the backward
 * leg matched nothing and the chart had an empty strip from the join on. The
 * path is cut at the device's projection onto it: the first vertex kept is the
 * first one not behind the device.
 */
export function usablePrediction(
	trail: [number, number][],
	predicted: [number, number][]
): [number, number][] {
	if (!predicted.length || !trail.length) return predicted.length ? predicted : [];
	const here = trail[trail.length - 1];
	const start = predicted[0];
	if (haversineM(here[0], here[1], start[0], start[1]) > MAX_PREDICTION_GAP_M) return [];
	return predicted.slice(firstAhead(here, predicted));
}

/**
 * Index of the first vertex of `path` at or past the projection of `p` onto it
 * (the nearest segment; the earliest on a tie), in a local plane around `p`.
 * `path.length` when `p` lies beyond the path's end.
 */
export function firstAhead(p: [number, number], path: [number, number][]): number {
	return projectOnto(p, path).first;
}

/** firstAhead's index, and the distance from `p` to the projection, metres. */
export function projectOnto(p: [number, number], path: [number, number][]) {
	if (path.length < 2) {
		const offM = path.length ? haversineM(p[0], p[1], path[0][0], path[0][1]) : Infinity;
		return { first: 0, offM };
	}
	const kx = Math.cos((p[1] * Math.PI) / 180);
	const xy = (q: [number, number]) => [(q[0] - p[0]) * kx, q[1] - p[1]];
	let best = Infinity;
	let first = 0;
	for (let i = 0; i < path.length - 1; i++) {
		const [ax, ay] = xy(path[i]);
		const [bx, by] = xy(path[i + 1]);
		const dx = bx - ax;
		const dy = by - ay;
		const len2 = dx * dx + dy * dy;
		const raw = len2 > 0 ? -(ax * dx + ay * dy) / len2 : 0;
		const t = Math.max(0, Math.min(1, raw));
		const d2 = (ax + t * dx) ** 2 + (ay + t * dy) ** 2;
		if (d2 < best) {
			best = d2;
			first = raw <= 0 ? i : raw <= 1 ? i + 1 : i + 2;
		}
	}
	// The plane is in degrees of latitude.
	return { first, offM: (Math.sqrt(best) * Math.PI * EARTH_R) / 180 };
}

/** A join shorter than this points wherever the fix's scatter puts it and draws a kink. */
export const MIN_JOIN_M = 5;

/**
 * The predicted segments redrawn from `here`: one segment from `here` to the
 * first vertex ahead, in the speed of the hop `here` is on, then the rest as
 * they are. Empty when `here` is past the end or further than OFF_CORRIDOR_M
 * from the path: that prediction is used up or for another road.
 */
export function anchorPrediction<T extends { path: number[][] }>(
	segments: readonly T[],
	here: [number, number]
): T[] {
	if (!segments.length) return [];
	const path = [segments[0].path[0], ...segments.map((s) => s.path[1])] as [number, number][];
	const { first, offM } = projectOnto(here, path);
	if (offM > OFF_CORRIDOR_M || first >= path.length) return [];
	let join = first;
	while (
		join + 1 < path.length &&
		haversineM(here[0], here[1], path[join][0], path[join][1]) < MIN_JOIN_M
	)
		join++;
	const on = segments[Math.max(0, first - 1)];
	return [{ ...on, path: [here, path[join]] }, ...segments.slice(join)];
}

/**
 * A forecast that starts at the newest fix, joined to the followed vehicle: from
 * behind over the fixes it has yet to reach, run on past the newest from where it is.
 */
export function leadIn<T extends { path: number[][]; speed: number }>(
	segments: T[],
	at: { lng: number; lat: number; ahead: { lng: number; lat: number; speed?: number }[] } | null
): T[] {
	if (!at || !segments.length) return segments;
	if (!at.ahead.length) {
		const on = anchorPrediction(segments, [at.lng, at.lat]);
		return on.length ? on : segments;
	}
	const way: T[] = [];
	let from = [at.lng, at.lat];
	for (const fix of at.ahead) {
		const to = [fix.lng, fix.lat];
		if (to[0] !== from[0] || to[1] !== from[1])
			way.push({ ...segments[0], path: [from, to], speed: fix.speed ?? segments[0].speed });
		from = to;
	}
	return [...way, ...segments];
}

/** A standing car's counter does not advance, so the km trim alone keeps every fix; this bounds the per-tick work. */
export const TRAIL_MAX_FIXES = 10_000;

/** The most recent `trailKm` of axis distance, at most TRAIL_MAX_FIXES fixes, oldest first. */
export function trimTrail<T extends { x: number }>(fixes: T[], trailKm = TRAIL_KM): T[] {
	if (!fixes.length) return [];
	const from = fixes[fixes.length - 1].x - trailKm;
	let i = fixes.length - 1;
	while (i > 0 && fixes[i - 1].x >= from) i--;
	return fixes.slice(Math.max(i, fixes.length - TRAIL_MAX_FIXES));
}

/**
 * `held` and `more` as one list ascending by t. A t already held keeps the held
 * fix; a repeat inside `more` counts once. Fixes landing in a hole of `held`
 * go into it, not onto either end. Nothing new: the same length as `held`.
 */
export function mergeByTime<T extends { t: number }>(held: readonly T[], more: readonly T[]): T[] {
	const seen = new Set(held.map((f) => f.t));
	const fresh: T[] = [];
	for (const f of more) {
		if (seen.has(f.t)) continue;
		seen.add(f.t);
		fresh.push(f);
	}
	return fresh.length ? [...held, ...fresh].sort((a, b) => a.t - b.t) : held.slice();
}

interface RouteStatsSpeed {
	mode: 'speed';
	edges: number[];
	accel_edges?: number[];
	cells_total: number;
	cells_matched: number;
	positions: SpeedPositionRow[];
}

/**
 * `ys` at `v`, linear between the points (xs[k], ys[k]); xs ascending, ends clamped.
 * Where xs repeats the later y wins, so a map built from a path that stood still
 * stays a function.
 */
export function piecewiseLinear(xs: readonly number[], ys: readonly number[], v: number): number {
	if (!xs.length) return v;
	if (v <= xs[0]) return ys[0];
	if (v >= xs[xs.length - 1]) return ys[ys.length - 1];
	let lo = 0;
	let hi = xs.length - 1;
	while (hi - lo > 1) {
		const mid = (lo + hi) >> 1;
		if (xs[mid] <= v) lo = mid;
		else hi = mid;
	}
	const d = xs[hi] - xs[lo];
	return d > 0 ? ys[lo] + ((ys[hi] - ys[lo]) * (v - xs[lo])) / d : ys[hi];
}

/** The state's `error` for a trail with no extent (a parked device): shown as a hint, not an error. */
export const NOT_MOVING = 'The device is not moving: no route to analyse yet.';
/** The state's `error` for under MIN_CORRIDOR_KM of track: a wait, not an error. */
export const NO_TRACK = 'not enough track yet';

/**
 * Price an arbitrary polyline: coords → route-stats → corridor, sections.
 *
 * Nothing below this line knows where the geometry came from. The fly-by passes
 * trail ++ prediction, but a planned route and a replayed track are the same kind
 * of input, so a cursor other than a live device reuses this rather than the
 * wrapper below. The returned state carries no cursor: `positionKm` is 0 and
 * `trail` empty until a caller places one.
 *
 * `axisKm`, one value per coord ascending, lays the polyline onto another axis
 * (the feed's distance): route-stats' cum_km is mapped through it, the columns
 * start on the 20 m lattice at or before axisKm[0] (`corridor.originKm`), and
 * coords' `cumM` comes out in axis metres. Without it the corridor starts at 0
 * and the axis is the polyline's own length.
 *
 * `floorKmh` raises the top of the speed axis, so a corridor whose history is all
 * slow still has room for a cursor moving faster than any of it. `extra` is
 * merged into the request body (route-stats' accel, hour, hour_fallback).
 */
export async function buildCorridorState(
	rawCoords: [number, number][],
	floorKmh = 0,
	fetchImpl: typeof fetch = fetch,
	alreadyDecimated = false,
	extra: Record<string, unknown> = {},
	axisKm?: readonly number[]
): Promise<FlyByState> {
	const state = emptyState();
	const coords = alreadyDecimated ? rawCoords.slice() : decimate(rawCoords);
	if (coords.length < 2) {
		state.error = NO_TRACK;
		return state;
	}

	if (!routeHasExtent(coords)) {
		state.error = NOT_MOVING;
		return state;
	}

	// Before the fetch: a polyline too short to draw is not worth pricing.
	const cum = cumulativeM(coords);
	const polyKm = cum[cum.length - 1] / 1000;
	if (!(polyKm >= MIN_CORRIDOR_KM)) {
		state.error = NO_TRACK;
		return state;
	}

	const res = await fetchImpl('/api/route-stats', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ ...extra, coords, mode: 'speed' })
	});
	const payload: unknown = await res.json().catch(() => ({}));
	if (!res.ok) {
		state.error = (payload as { error?: string }).error ?? `HTTP ${res.status}`;
		return state;
	}
	const stats = payload as RouteStatsSpeed;

	// Polyline km → axis km. Identity without an axis.
	const polyKms = cum.map((m) => m / 1000);
	const toAxis =
		axisKm && axisKm.length === coords.length
			? (km: number) => piecewiseLinear(polyKms, axisKm, km)
			: (km: number) => km;
	let origin = 0;
	let routeKm = polyKm;
	if (axisKm && axisKm.length === coords.length) {
		const colKm = DEFAULT_COL_M / 1000;
		origin = Math.floor(axisKm[0] / colKm) * colKm;
		routeKm = Math.max(1, Math.ceil((axisKm[axisKm.length - 1] - origin) / colKm - 1e-9)) * colKm;
	}

	state.coords = coords;
	state.cumM = cum.map((m) => toAxis(m / 1000) * 1000);
	const positions = stats.positions.map((p) => ({ ...p, cum_km: toAxis(p.cum_km) }));
	const corridor = buildCorridor(
		positions.map((p) => ({ ...p, cum_km: p.cum_km - origin })),
		stats.edges,
		routeKm,
		undefined,
		floorKmh
	);
	corridor.originKm = origin;
	state.corridor = corridor;
	state.sections = sectionsFromProfile(corridor.stats.p50, corridor.stats.n, corridor.colM).map(
		(sec) => ({ ...sec, km0: sec.km0 + origin, km1: sec.km1 + origin })
	);
	state.cellsMatched = stats.cells_matched;
	state.cellsTotal = stats.cells_total;
	state.positions = positions;
	state.edges = stats.edges;
	state.accelEdges = stats.accel_edges ?? null;
	return state;
}

/**
 * One rebuild: trail ++ prediction → a corridor on the feed's axis.
 *
 * `predictedPath` is future_path.js's segments in order; pass an empty array and
 * the corridor is the trail alone, which is what a stationary device has.
 * `predictedKmh` is their speed_kmh, the step from vertex k to k + 1; it comes
 * out as the state's `predictedKmh`, on the corridor's own vertices.
 *
 * Each trail fix carries its x. The newest fix is the junction: the prediction
 * lies beyond it by its own path length. The state's trail is the fixes given;
 * the engine replaces it with its live one.
 */
export async function buildFlyByState(
	trail: Fix[],
	predictedPath: [number, number][],
	fetchImpl: typeof fetch = fetch,
	extra: Record<string, unknown> = {},
	predictedKmh: readonly number[] = []
): Promise<FlyByState> {
	const trailCoords: [number, number][] = trail.map((f) => [f.lon, f.lat]);
	const ahead = usablePrediction(trailCoords, predictedPath);
	// usablePrediction keeps a tail of the path: its vertex k is predictedPath's cut + k.
	const cut = predictedPath.length - ahead.length;
	const maxKmh = trail.reduce((m, f) => Math.max(m, f.kmh), 0);

	// Thin the two halves separately so the device keeps an index of its own in
	// the result: thinning the concatenation merges points across the junction.
	// Thin the trail from the device backwards, not from its far end forwards.
	// trimTrail cuts the far end at whichever fix crosses TRAIL_KM, so that end
	// moves every rebuild; anchoring the thinning there shifts the whole 15 m grid
	// under the device. Anchored at the device instead, the points near it are the
	// same ones before and after, and only the far end churns.
	const n = trailCoords.length;
	// Indices into the trail of the vertices kept, ascending.
	const kept = decimateIdx([...trailCoords].reverse())
		.map((i) => n - 1 - i)
		.reverse();
	const dTrail = kept.map((i) => trailCoords[i]);
	const aheadKept = ahead.length ? decimateIdx(ahead) : [];
	const dAhead = aheadKept.map((i) => ahead[i]);

	// Axis position of every posted vertex: a trail vertex is its fix's x; a
	// predicted one is the newest fix's x plus the path length from the device.
	const all = [...dTrail, ...dAhead];
	const cum = cumulativeM(all);
	const junction = Math.max(0, dTrail.length - 1);
	const xNew = trail.length ? trail[trail.length - 1].x : 0;
	const axisKm = all.map((_, i) =>
		i < dTrail.length ? trail[kept[i]].x : xNew + (cum[i] - cum[junction]) / 1000
	);

	const state = await buildCorridorState(all, maxKmh, fetchImpl, true, extra, axisKm);
	if (!state.corridor) return state;

	if (dAhead.length) {
		const step = (k: number) => predictedKmh[k] ?? null;
		const kmh: (number | null)[] = dTrail.map(() => null);
		// The hop from the device onto the prediction: the step the device is on, or
		// the first one when the prediction starts ahead of it.
		if (dTrail.length) kmh[dTrail.length - 1] = step(Math.max(0, cut - 1));
		for (let j = 0; j < dAhead.length - 1; j++) kmh.push(step(cut + aheadKept[j]));
		kmh.push(null);
		state.predictedKmh = kmh;
	}

	state.positionKm = xNew;
	state.predictionFromKm = dAhead.length ? xNew : null;
	state.speedKmh = trail.length ? trail[trail.length - 1].kmh : 0;
	state.trail = trail.map((f) => ({ km: f.x, kmh: f.kmh, t: f.t, lon: f.lon, lat: f.lat }));
	return state;
}

/** Axis km at the end of the corridor's columns. */
export function corridorEndKm(c: Corridor): number {
	return (c.originKm ?? 0) + c.routeKm;
}
