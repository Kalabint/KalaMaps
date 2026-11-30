/**
 * Assembles the corridor the fly-by flies, for a device that is simply moving.
 *
 * The x-axis is distance along [where the device has been] ++ [where predict-path
 * says it is going], so the device sits exactly at the junction and needs no
 * planned route. Both halves are priced by one /api/route-stats call, the same
 * endpoint the route-analysis page uses.
 *
 * Rebuild is gated on movement, not on a timer: REFRESH_M of travel is one POST,
 * which at motorway speed is a request every few seconds and at a standstill is
 * none at all. Between rebuilds the position advances along the corridor that is
 * already loaded, by snapping forward from the previous index.
 */
import {
	bakeStrip,
	buildCorridor,
	sectionsFromProfile,
	type Corridor,
	type Section
} from '$lib/components/stats/flyby';
import type { SpeedPositionRow } from '$lib/components/stats/routeChart';

const EARTH_R = 6_371_000;
/** Movement that triggers a rebuild of the corridor. */
export const REFRESH_M = 250;
/**
 * Snap distance past which the corridor is taken to be the wrong road.
 *
 * Replaying a recorded 82 km journey through this loop, the snap sits at p50
 * 9 m and p90 16-20 m, so anything past ~60 m is not GPS scatter: it is the
 * predicted path having committed to another branch, or a straight chord across
 * a fix gap. Snapping onto it anyway pins the marker at the point where the two
 * diverge, and it then stalls while the speed readout keeps moving.
 */
export const OFF_CORRIDOR_M = 60;
/** Least time between two rebuilds forced by the snap, so a device that is
 * genuinely nowhere near any corridor cannot rebuild on every fix. */
export const OFF_CORRIDOR_COOLDOWN_MS = 10_000;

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

export type RebuildReason = 'first' | 'moved' | 'off-corridor';

/**
 * Whether this fix should rebuild the corridor, and what asked for it.
 *
 * Movement is the usual trigger. The snap is the second one: the corridor ahead
 * of the device is a prediction, and a prediction that took the other branch at
 * a fork is not a corridor the device is on at all.
 */
export function rebuildReason(o: {
	hasCorridor: boolean;
	movedM: number;
	offM: number | null;
	sinceForcedMs: number;
}): RebuildReason | null {
	if (!o.hasCorridor) return 'first';
	if (o.movedM >= REFRESH_M) return 'moved';
	if (o.offM != null && o.offM > OFF_CORRIDOR_M && o.sinceForcedMs >= OFF_CORRIDOR_COOLDOWN_MS)
		return 'off-corridor';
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

export interface Fix {
	lon: number;
	lat: number;
	kmh: number;
	t: number;
}

export interface FlyByState {
	corridor: Corridor | null;
	strip: HTMLCanvasElement | null;
	sections: Section[];
	positionKm: number;
	/**
	 * Index into `coords` of the device, so later fixes snap forward from the same
	 * point the position was read at rather than from a guess about it.
	 */
	positionIdx: number;
	speedKmh: number;
	/**
	 * The device's own fixes on the corridor; t is the fix time, epoch ms. lon/lat
	 * are the fix as reported: km is snapped, so it cannot tell standing from moving.
	 */
	trail: { km: number; kmh: number; t: number; lon: number; lat: number }[];
	predictionFromKm: number | null;
	cellsMatched: number;
	cellsTotal: number;
	error: string | null;
	/** The posted geometry and its cumulative metres, for snapping later fixes onto it. */
	coords: [number, number][];
	cumM: number[];
	/**
	 * predict-path's speed on the hop from each vertex of `coords` to the next,
	 * km/h, from the prediction this corridor was built on. null on the trail and
	 * at the last vertex; empty when the corridor has no prediction in it.
	 */
	predictedKmh: (number | null)[];
	/** route-stats' priced positions as they came, and the edges their CDFs are sampled at. */
	positions: SpeedPositionRow[];
	edges: number[];
	/** Present when the request asked for `accel`. */
	accelEdges: number[] | null;
}

export function emptyState(): FlyByState {
	return {
		corridor: null,
		strip: null,
		sections: [],
		positionKm: 0,
		positionIdx: 0,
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
 * Nearest point of the corridor to a position, searched forward from `fromIdx`.
 *
 * Scanning the whole corridor picks the wrong end of a route that doubles back on
 * itself, and the position then jumps between the two passes. Travel is forward,
 * so the search is too, with a small backward allowance for GPS scatter.
 */
export function snapForward(
	coords: [number, number][],
	cumM: number[],
	lon: number,
	lat: number,
	fromIdx: number,
	backTolerance = 12
): { idx: number; km: number; offM: number } {
	const start = Math.max(0, fromIdx - backTolerance);
	let best = start;
	let bestD = Infinity;
	for (let i = start; i < coords.length; i++) {
		const d = haversineM(coords[i][0], coords[i][1], lon, lat);
		if (d < bestD) {
			bestD = d;
			best = i;
		}
	}
	return { idx: best, km: cumM[best] / 1000, offM: bestD };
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
	if (path.length < 2) return 0;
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
	return first;
}

/** The most recent TRAIL_KM of fixes, oldest first. */
export function trimTrail(fixes: Fix[], trailKm = TRAIL_KM): Fix[] {
	let run = 0;
	for (let i = fixes.length - 1; i > 0; i--) {
		run += haversineM(fixes[i - 1].lon, fixes[i - 1].lat, fixes[i].lon, fixes[i].lat);
		if (run > trailKm * 1000) return fixes.slice(i);
	}
	return fixes.slice();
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
 * Price an arbitrary polyline: coords → route-stats → corridor, strip, sections.
 *
 * Nothing below this line knows where the geometry came from. The fly-by passes
 * trail ++ prediction, but a planned route and a replayed track are the same kind
 * of input, so a cursor other than a live device reuses this rather than the
 * wrapper below. The returned state carries no cursor: `positionKm` is 0 and
 * `trail` empty until a caller places one.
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
	extra: Record<string, unknown> = {}
): Promise<FlyByState> {
	const state = emptyState();
	const coords = alreadyDecimated ? rawCoords.slice() : decimate(rawCoords);
	if (coords.length < 2) {
		state.error = 'not enough track yet';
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

	const cum = cumulativeM(coords);
	state.coords = coords;
	state.cumM = cum;
	const routeKm = cum[cum.length - 1] / 1000;
	if (!(routeKm >= MIN_CORRIDOR_KM)) {
		state.error = 'not enough track yet';
		return state;
	}

	const corridor = buildCorridor(stats.positions, stats.edges, routeKm, undefined, floorKmh);
	state.corridor = corridor;
	state.strip = bakeStrip(corridor.grid);
	state.sections = sectionsFromProfile(corridor.stats.p50, corridor.stats.n, corridor.colM);
	state.cellsMatched = stats.cells_matched;
	state.cellsTotal = stats.cells_total;
	state.positions = stats.positions;
	state.edges = stats.edges;
	state.accelEdges = stats.accel_edges ?? null;
	return state;
}

/**
 * One rebuild: trail ++ prediction → a corridor with the device on it.
 *
 * `predictedPath` is future_path.js's segments in order; pass an empty array and
 * the corridor is the trail alone, which is what a stationary device has.
 * `predictedKmh` is their speed_kmh, the step from vertex k to k + 1; it comes
 * out as the state's `predictedKmh`, on the corridor's own vertices.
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
	// the result. Thinning the concatenation merges points across the junction,
	// which leaves the device's distance-along and the array it is snapped onto
	// measured two different ways: on rebuild the position then moves by the
	// difference, which showed up as a 7.1 px jump every 10 s in a 90 s replay
	// against 0.19 px on an ordinary frame.
	// Thin the trail from the device backwards, not from its far end forwards.
	// trimTrail cuts the far end at whichever fix crosses TRAIL_KM, so that end
	// moves every rebuild; anchoring the thinning there shifts the whole 15 m grid
	// under the device and its distance-along changes by up to COORD_STEP_M for no
	// movement. Anchored at the device instead, the points near it are the same
	// ones before and after, and only the far end churns.
	const n = trailCoords.length;
	// Indices into the trail of the vertices kept, ascending.
	const kept = decimateIdx([...trailCoords].reverse())
		.map((i) => n - 1 - i)
		.reverse();
	const dTrail = kept.map((i) => trailCoords[i]);
	const aheadKept = ahead.length ? decimateIdx(ahead) : [];
	const dAhead = aheadKept.map((i) => ahead[i]);
	const state = await buildCorridorState([...dTrail, ...dAhead], maxKmh, fetchImpl, true, extra);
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

	// The device sits where the trail ends, which is where the prediction begins.
	// Read off the same cumulative array that snapForward reads, so a rebuild does
	// not change how the position is measured, only what it is measured against.
	const idx = Math.max(0, dTrail.length - 1);
	state.positionIdx = idx;
	state.positionKm = state.cumM[idx] / 1000;
	state.predictionFromKm = dAhead.length ? state.positionKm : null;
	state.speedKmh = trail.length ? trail[trail.length - 1].kmh : 0;
	// Trail km on the corridor's own cumM, the scale of the columns and the cursor.
	// The corridor behind the device IS the thinned trail, so each fix's km is read
	// off its own path: the kept vertex before it plus its share, by path length,
	// of the hop to the next kept vertex. Snapping to the nearest vertex instead
	// put a fix of an out-and-back drive on the return leg of the same road, 1.35
	// km further along, and every later fix of the outbound leg stayed there.
	state.trail = trailKm(trail, kept, state.cumM).map((km, i) => ({
		km,
		kmh: trail[i].kmh,
		t: trail[i].t,
		lon: trail[i].lon,
		lat: trail[i].lat
	}));
	return state;
}

/**
 * Each fix's km along the thinned trail: `kept` are the trail indices of the
 * thinned vertices (first and last included), `cumM` their cumulative metres.
 * Non-decreasing by construction.
 */
export function trailKm(trail: Fix[], kept: number[], cumM: number[]): number[] {
	const out = new Array<number>(trail.length).fill(0);
	for (let j = 0; j < kept.length; j++) {
		const a = kept[j];
		const b = j + 1 < kept.length ? kept[j + 1] : a;
		let run = 0;
		const step: number[] = [0];
		for (let i = a + 1; i <= b; i++) {
			run += haversineM(trail[i - 1].lon, trail[i - 1].lat, trail[i].lon, trail[i].lat);
			step.push(run);
		}
		const span = (cumM[j + 1] ?? cumM[j]) - cumM[j];
		for (let i = a; i <= b; i++)
			out[i] = (cumM[j] + (run > 0 ? (step[i - a] / run) * span : 0)) / 1000;
	}
	return out;
}
