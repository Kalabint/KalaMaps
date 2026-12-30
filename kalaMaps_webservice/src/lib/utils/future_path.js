/**
 * future_path.js: predict-path fetcher.
 *
 * Call updateFuturePath(position) on each LiveData tick. It holds the last answer,
 * cuts off what lies behind the car, and asks again only when asksAgain says so.
 * A car that stands gets none. A later answer on the same way only adds to the
 * far end: what is shown stays where it is.
 */
import { futurePathData, futurePathForecast } from '$lib/stores/shared';
import { MIN_TRIP_EXTENT_M, STOP_S } from '$lib/shared/trips';
import { KNOTS_TO_KMH } from '$lib/shared/units';
import { haversineM, projectOnto } from '$lib/utils/flybyCorridor';
import { LIVE_MOVING_KMH } from '$lib/utils/pulseLive';

const MIN_MOVE_M = 50; // minimum movement before re-fetching
/** Further than this beside the driven way the car is on another road. */
const OFF_WAY_M = 35;
/** A way that parted is decided this many hops (25 m each) behind the fork. */
const DECIDED_HOPS = 3;
/** An answer within this of the held way, metres, is the same way. */
const SAME_WAY_M = 30;
/** Some 5 m in degrees of latitude. */
const AHEAD_DEG = 5 / 111320;
/** How far on the new way the next hop of the held one is looked for. */
const NEXT_HOPS = 4;
/** The endpoint's default horizon, seconds. */
const HORIZON_S = 120;
/** Seconds of the way the map draws, however far the held answer reaches. */
const MAP_LINE_S = 90;
/** How much further than must be held is asked for, so that one answer lasts a while. */
const REACH_SPARE = 1.5;
/** The car's own way sent along: its length, and the least distance between two points. */
const TRAIL_M = 325;
const TRAIL_STEP_M = 20;

/** Prediction horizon in seconds; null = the endpoint's default (120 s, max 300). */
/** @type {number | null} */
let _horizonS = null;

/**
 * The horizon every later fetch asks for, whichever page triggers it: this module
 * is the one fetcher behind futurePathData. null restores the endpoint's default.
 * @param {number | null} s
 */
export function setFuturePathHorizon(s) {
	_horizonS = s;
}

/** Metres of way to hold ahead of the car, for a chart that shows it; 0: time alone counts. */
let _keepM = 0;

/**
 * At least this much way ahead is held from here on, however long the car takes for
 * it. 0 lets go.
 * @param {number} keepM
 */
export function setFuturePathReach(keepM) {
	_keepM = keepM;
	// The held answer may be too short now: the next fix asks without moving first.
	_askedAt = null;
}

/**
 * The answer being shown.
 * @typedef {object} HeldPath
 * @property {'driven' | 'statistics'} source
 * @property {import('$lib/stores/shared').PathHop[]} hops the most likely way, whole
 * @property {number[]} eta_s seconds each hop takes
 * @property {number} [reachM] metres of way that were asked for
 * @property {{ at: number, hops: import('$lib/stores/shared').PathHop[] }[]} branches
 *   the other ways and the hop at which they part
 */

/** @type {HeldPath | null} */
let _held = null;
/** The first hop of it in the stores; null before an answer is shown. @type {number | null} */
let _shownFrom = null;
/** @type {[number, number] | null} */
let _askedAt = null;
/** The car's own way, newest first. @type {[number, number][]} */
let _trail = [];
/** The answer to a request made before a clear belongs to another car. */
let _epoch = 0;
/** The epoch of the request under way. @type {number | null} */
let _inflight = null;
/** Where the car was last seen to move off. @type {[number, number] | null} */
let _anchor = null;
/** A clock of its own, since a standing phone may send nothing at all. */
let _standTimer = /** @type {ReturnType<typeof setTimeout> | undefined} */ (undefined);
let _stood = false;

/**
 * Where the car is on the held way: the first hop it has not finished, and the
 * distance beside it.
 * @param {HeldPath} held
 * @param {[number, number]} here
 */
function placeOn(held, here) {
	const line = /** @type {[number, number][]} */ ([
		held.hops[0].path[0],
		...held.hops.map((h) => h.path[1])
	]);
	const { first, offM } = projectOnto(here, line);
	return { hop: Math.max(0, first - 1), offM };
}

/** @param {import('$lib/stores/shared').PathHop} h */
const hopM = (h) =>
	_distM(/** @type {[number, number]} */ (h.path[0]), /** @type {any} */ (h.path[1]));

/**
 * Whether the car needs a new answer. The statistics are asked every MIN_MOVE_M:
 * they carry no more than the next stretch. A driven way holds while the car is on
 * it, until half of the horizon's time is used up or a fork on it is decided, which
 * changes the shares of everything behind the fork; and, where `keepM` of way is to
 * be held, until less is left. A way that ends before what was asked for is asked
 * about again only once half of it is behind.
 * @param {HeldPath | null} held
 * @param {[number, number]} here
 * @param {number} movedM distance from where the last question was asked
 * @param {number} [keepM]
 * @param {number} [horizonS]
 */
export function asksAgain(held, here, movedM, keepM = 0, horizonS = HORIZON_S) {
	if (movedM < MIN_MOVE_M) return false;
	if (!held || held.source !== 'driven' || !held.hops.length) return true;
	const { hop, offM } = placeOn(held, here);
	if (offM > OFF_WAY_M) return true;
	const total = held.eta_s.reduce((a, b) => a + b, 0);
	const left = held.eta_s.slice(hop).reduce((a, b) => a + b, 0);
	if (left < Math.min(total, horizonS) / 2) return true;
	if (held.branches.some((b) => hop >= b.at + DECIDED_HOPS)) return true;
	if (!keepM) return false;
	const asked = held.reachM ?? 0;
	if (asked < keepM * REACH_SPARE) return true;
	const m = held.hops.map(hopM);
	const totalM = m.reduce((a, b) => a + b, 0);
	const leftM = m.slice(hop).reduce((a, b) => a + b, 0);
	return leftM < (totalM >= 0.9 * asked ? keepM : Math.min(keepM, totalM / 2));
}

/**
 * `next`, with the held way's own geometry from hop `from` for as long as the two
 * run together: a later answer follows another of the earlier drives, a few metres
 * off, and the line would shift with every question. Speeds, times and shares are
 * the new ones.
 * @param {HeldPath} held
 * @param {number} from
 * @param {HeldPath} next
 * @returns {HeldPath}
 */
export function joined(held, from, next) {
	if (held.source !== 'driven' || next.source !== 'driven' || !next.hops.length) return next;
	const line = /** @type {[number, number][]} */ ([
		next.hops[0].path[0],
		...next.hops.map((h) => h.path[1])
	]);
	/** @type {import('$lib/stores/shared').PathHop[]} */
	const hops = [];
	/** @type {number[]} */
	const eta = [];
	/** The hop of `next` the kept way has got to. */
	let at = 0;
	for (const old of held.hops.slice(from)) {
		// Only the next few hops: where a way crosses itself the nearest one may be far on.
		const near = line.slice(at, at + NEXT_HOPS + 1);
		const { first, offM } = projectOnto(/** @type {[number, number]} */ (old.path[1]), near);
		if (offM > SAME_WAY_M) break;
		at += Math.max(0, first - 1);
		const same = next.hops[Math.min(at, next.hops.length - 1)];
		hops.push({ path: old.path, speed_kmh: same.speed_kmh, share: same.share });
		eta.push(next.eta_s[Math.min(at, next.eta_s.length - 1)]);
	}
	if (!hops.length) return next;
	const kept = hops.length;
	const [before, end] = hops[kept - 1].path;
	// On from the first new vertex that lies ahead of the kept end, not beside or behind it.
	const kx = Math.cos((end[1] * Math.PI) / 180);
	const [dx, dy] = [(end[0] - before[0]) * kx, end[1] - before[1]];
	const ahead = (/** @type {number[]} */ p) =>
		((p[0] - end[0]) * kx * dx + (p[1] - end[1]) * dy) / (Math.hypot(dx, dy) || 1) > AHEAD_DEG;
	let j = at;
	while (j < next.hops.length && !ahead(next.hops[j].path[1])) j++;
	if (j < next.hops.length) {
		hops.push({ ...next.hops[j], path: [end, next.hops[j].path[1]] }, ...next.hops.slice(j + 1));
		eta.push(...next.eta_s.slice(j));
	}
	/** A fork beside the kept way parts at the kept hop nearest it. @param {number[]} p */
	const nearest = (p) => {
		const d = hops
			.slice(0, kept)
			.map((h) => _distM(/** @type {any} */ (h.path[1]), /** @type {any} */ (p)));
		return d.indexOf(Math.min(...d));
	};
	const branches = next.branches.map((b) => ({
		at: b.at >= j || !b.hops.length ? kept + b.at - j : nearest(b.hops[0].path[0]),
		hops: b.hops
	}));
	return { ...next, hops, eta_s: eta, branches };
}

/**
 * The part of the way and of its other ways that the map draws: `seconds` from the
 * car, however far the held answer reaches.
 * @param {import('$lib/stores/shared').PathHop[]} hops
 * @param {import('$lib/stores/shared').PathHop[][]} branches
 */
export function mapLine(hops, branches, seconds = MAP_LINE_S) {
	/** @param {import('$lib/stores/shared').PathHop[]} way @param {number} s */
	const within = (way, s) => {
		let t = 0;
		const end = way.findIndex((h) => (t += (hopM(h) * 3.6) / Math.max(1, h.speed_kmh)) > s);
		return end < 0 ? way : way.slice(0, end);
	};
	/** Seconds along the way to where another leaves it. @param {number[]} p */
	const until = (p) => {
		let t = 0;
		let best = Infinity;
		let at = 0;
		for (const h of hops) {
			const d = _distM(/** @type {any} */ (h.path[0]), /** @type {any} */ (p));
			if (d < best) [best, at] = [d, t];
			t += (hopM(h) * 3.6) / Math.max(1, h.speed_kmh);
		}
		return at;
	};
	return {
		hops: within(hops, seconds),
		branches: branches
			.map((b) => (b.length ? within(b, seconds - until(b[0].path[0])) : b))
			.filter((b) => b.length)
	};
}

/**
 * Puts what lies ahead of `here` into the stores, when that is another stretch
 * than the one they hold.
 * @param {[number, number]} here
 */
function show(here) {
	if (!_held) return;
	const hop = _held.hops.length ? placeOn(_held, here).hop : 0;
	if (hop === _shownFrom) return;
	_shownFrom = hop;
	futurePathForecast.set({
		source: _held.source,
		branches: _held.branches.filter((b) => b.at >= hop).map((b) => b.hops)
	});
	futurePathData.set(_held.hops.slice(hop));
}

/** Takes the forecast away, the one shown as well as the one under way. */
function drop() {
	if (!_held && _inflight !== _epoch) return;
	futurePathData.set([]);
	futurePathForecast.set(null);
	_held = null;
	_shownFrom = null;
	_askedAt = null;
	_epoch++;
}

/** The next fix starts the clock of STOP_S anew. */
function forgetStand() {
	_anchor = null;
	_stood = false;
	clearTimeout(_standTimer);
}

/**
 * Restarts the clock of STOP_S once the car is away from where it last moved off.
 * @param {[number, number]} here
 */
function watchStand(here) {
	if (_anchor && _distM(_anchor, here) <= MIN_TRIP_EXTENT_M) return;
	_anchor = here;
	_stood = false;
	clearTimeout(_standTimer);
	_standTimer = setTimeout(() => {
		_stood = true;
		drop();
	}, STOP_S * 1000);
}

/**
 * @param {{ lon: number, lat: number, speed_kmh: number, share?: number }[]} segs
 * @returns {import('$lib/stores/shared').PathHop[]}
 */
const hopsOf = (segs) =>
	segs.slice(1).map((next, i) => ({
		path: [
			[segs[i].lon, segs[i].lat],
			[next.lon, next.lat]
		],
		speed_kmh: segs[i].speed_kmh,
		share: next.share
	}));

/**
 * @param {{ longitude: number, latitude: number, course?: number, speed?: number,
 *   ignition?: boolean }} position
 *   speed is the raw Traccar field, i.e. KNOTS -- converted here, since the endpoint takes km/h.
 * @param {string | null} [device] the car's deviceRefKey: its own earlier drives count more
 */
export async function updateFuturePath(position, device) {
	const { longitude, latitude, course, speed, ignition } = position;
	if (longitude == null || latitude == null) return;
	/** @type {[number, number]} */
	const here = [longitude, latitude];

	if (!_trail.length || _distM(_trail[0], here) >= TRAIL_STEP_M) {
		_trail.unshift(here);
		let m = 0;
		const end = _trail.findIndex((p, i) => i > 0 && (m += _distM(_trail[i - 1], p)) > TRAIL_M);
		if (end > 0) _trail.length = end + 1;
	}

	const slow = speed != null && speed * KNOTS_TO_KMH < LIVE_MOVING_KMH;
	// Ignition off alone is not parked: some trackers report it off while driving.
	if (slow && ignition === false) {
		// The next start of the engine has its line at once.
		forgetStand();
		return drop();
	}
	watchStand(here);
	if (_stood) return drop();
	show(here);
	// Without an ignition, slow and nothing held is a phone at rest.
	if (slow && ignition === undefined && !_held) return;

	const moved = _askedAt ? _distM(_askedAt, here) : Infinity;
	if (_inflight !== null || !asksAgain(_held, here, moved, _keepM, _horizonS ?? HORIZON_S)) return;
	_askedAt = here;
	const reachM = _keepM * REACH_SPARE;
	const epoch = _epoch;
	_inflight = epoch;

	try {
		const url = new URL('/api/predict-path', window.location.origin);
		url.searchParams.set('lat', latitude.toString());
		url.searchParams.set('lon', longitude.toString());
		if (course != null) url.searchParams.set('course', course.toString());
		// Seeding the integrator with the device's real pace, instead of letting it start from the
		// cell's historical mean, is what stops the first seconds of the path being paced by a guess.
		if (speed != null) url.searchParams.set('speed', (speed * KNOTS_TO_KMH).toString());
		if (_horizonS != null) url.searchParams.set('horizon', _horizonS.toString());
		if (reachM) url.searchParams.set('reach', reachM.toString());
		if (device) url.searchParams.set('device', device);
		if (_trail.length > 1)
			url.searchParams.set('trail', _trail.map((p) => p.map((v) => v.toFixed(5)).join()).join(';'));

		const res = await fetch(url.toString());
		if (!res.ok || epoch !== _epoch) return;

		const data = await res.json();
		if (epoch !== _epoch) return;
		const segs = data.segments ?? [];
		/** @type {HeldPath} */
		const next = {
			reachM,
			source: data.source === 'driven' ? 'driven' : 'statistics',
			hops: hopsOf(segs),
			eta_s: segs
				.slice(1)
				.map((/** @type {{ t_s: number }} */ s, /** @type {number} */ i) => s.t_s - segs[i].t_s),
			branches: (data.branches ?? []).map((/** @type {{ at: number, segments: any[] }} */ b) => ({
				at: b.at,
				hops: hopsOf(b.segments)
			}))
		};
		const on = _held?.hops.length ? placeOn(_held, _trail[0]) : null;
		_held = _held && on && on.offM <= OFF_WAY_M ? joined(_held, on.hop, next) : next;
		_shownFrom = null;
		show(_trail[0]);
	} catch {
		// silently ignore: predict-path is best-effort
	} finally {
		_inflight = null;
	}
}

/** Clear the future path (e.g. when device is stopped or deselected). */
export function clearFuturePath() {
	futurePathData.set([]);
	futurePathForecast.set(null);
	_held = null;
	_shownFrom = null;
	_askedAt = null;
	_trail = [];
	_epoch++;
	forgetStand();
}

/**
 * @param {[number, number]} a
 * @param {[number, number]} b
 */
const _distM = (a, b) => haversineM(a[0], a[1], b[0], b[1]);
