/**
 * The way ahead, read off the drives that came past here before: they are walked
 * together in equal steps, and the answer is the one real track the others stayed
 * on longest. Why, and the measured numbers: docs/design/path-prediction.md.
 *
 * Pure: the tracks come from storage/passes.ts, the answer goes out through
 * /api/predict-path.
 */
import type { DeviceRef } from '$lib/deviceRef';
import type { PassTrack } from '$lib/server/storage/passes';
import { droveOn, MIN_TRIP_EXTENT_M, STOP_S } from '$lib/shared/trips';

/** Tracks are compared at points this far apart along the road, metres. */
const STEP_M = 25;
/** Further than this beside a track is another road. */
const OFF_M = 20;
/** Two steps off in a row: one stray fix is not a junction. */
const OFF_STEPS = 2;
/** The car's own way that an earlier drive must share, metres; none when too few do. */
const SHARED_M = [300, 0];
const MIN_SHARED = 2;
/** Fixes this close to each other while the clock runs for STOP_S are a car that stands. */
const STAND_M = 150;
/** A way that comes back along itself this far has turned round; a hairpin's legs part sooner. */
const BACK_M = 75;
/** Manoeuvring about the place where a way ends stays within this of where it got there. */
const PARK_M = 50;
/** Drives of unknown opinion added to the count: one drive alone is not a certainty. */
const DOUBT = 0.5;
/** A drive of the car itself says this many times as much as another's. */
const OWN_WEIGHT = 10;
/** One at the same hour of the day says this many times as much as one at another. */
const HOUR_WEIGHT = 10;
/** Hours apart at which that has faded. */
const HOUR_SPAN = 2;
/** The car's own pace counts at first and fades into that of the earlier drives. */
const OWN_PACE_S = 20;
const MAX_BRANCHES = 2;
const MIN_BRANCH_SHARE = 0.1;
/** Drives that ended within this of each other ended at one place, metres. */
const END_SPAN_M = 100;
const MIN_END_SHARE = 0.2;
/** Once more of the drives than this have stopped on the way, the line stops too. */
const STOPPED_SHARE = 0.5;

export interface WayPoint {
	lon: number;
	lat: number;
	speed_kmh: number;
	heading: number;
	/** Seconds from the car to this point, and from this point to the next. */
	t_s: number;
	/** Share of the drives that went on to here, 0 to 1. */
	share: number;
}

export interface DrivenWay {
	source: 'driven';
	/** Drives the answer rests on. */
	passes: number;
	segments: WayPoint[];
	/** Other ways; `at` is the index in `segments` where they part. */
	branches: { at: number; share: number; segments: WayPoint[] }[];
	/** Where drives on the way stopped for good. */
	ends: { lon: number; lat: number; share: number }[];
}

/** Metres east and north of a point, for the few kilometres around it. */
function plane({ lng, lat }: { lng: number; lat: number }) {
	const ky = 111320;
	const kx = ky * Math.cos((lat * Math.PI) / 180);
	return {
		kx,
		ky,
		x: (lon: number) => (lon - lng) * kx,
		y: (la: number) => (la - lat) * ky
	};
}

const degrees = (east: number, north: number) =>
	((Math.atan2(east, north) * 180) / Math.PI + 360) % 360;

/** The way travelled is measured over at least this, metres, and at most so far back. */
const HEADING_FROM_M = 20;
const HEADING_TO_M = 60;

/**
 * Direction of travel in degrees: from the trail where it is long enough, since a
 * tracker without a course reports 0; else the reported course.
 */
export function headingOf(
	car: { lng: number; lat: number },
	trail: [number, number][],
	course: number | null
): number | null {
	const { x, y } = plane(car);
	for (const [lng, lat] of trail) {
		const m = Math.hypot(x(lng), y(lat));
		if (m > HEADING_TO_M) break;
		if (m >= HEADING_FROM_M) return degrees(-x(lng), -y(lat));
	}
	return course;
}

/** A track as points STEP_M apart, in metres east and north of the car. */
interface Line {
	x: number[];
	y: number[];
	t: number[];
	/** The car stood or turned round at the last point; else the track is not known any further. */
	stood: boolean;
}

interface Drive {
	on: Line;
	back: Line;
	weight: number;
}

/** Walks the points of `next` (x, y, t) from (x, y, t), leaving one every STEP_M. */
function stepLine(from: number[], next: Iterable<number[]>): Line {
	let [px, py, pt] = from;
	const line: Line = { x: [px], y: [py], t: [pt], stood: false };
	let need = STEP_M;
	for (const [x, y, t] of next) {
		const hop = Math.hypot(x - px, y - py);
		const wait = Math.abs(t - pt);
		if (hop < STAND_M && wait >= STOP_S) {
			line.stood = true;
			break;
		}
		if (!droveOn(wait)) break;
		// Fixes scattered about a standing car are not a way driven.
		if (hop < 8) continue;
		let done = 0;
		while (hop - done >= need) {
			done += need;
			const f = done / hop;
			line.x.push(px + f * (x - px));
			line.y.push(py + f * (y - py));
			line.t.push(pt + f * (t - pt));
			need = STEP_M;
		}
		need -= hop - done;
		[px, py, pt] = [x, y, t];
	}
	return line;
}

/**
 * The index in `line` at which it turns round: from there on it comes back for
 * BACK_M or more within OFF_M of where it went, the other way. `before` is the
 * way up to the line's first point, from that point back; a turn found in it is
 * before the line, index 0 or less.
 */
function turnOf(line: Line, before: Line): number | null {
	const lead = Math.min(before.x.length - 1, BACK_M / STEP_M);
	const x = [...before.x.slice(1, lead + 1).reverse(), ...line.x];
	const y = [...before.y.slice(1, lead + 1).reverse(), ...line.y];
	let run = 0;
	let turn = 0;
	for (let k = 2; k < x.length; k++) {
		const [dx, dy] = [x[k] - x[k - 1], y[k] - y[k - 1]];
		let went: number | null = null;
		// The latest first: the way out nearest the turn.
		for (let i = k - 2; i >= 0 && went === null; i--) {
			// Nearly all of the way is far off: a segment is at most STEP_M long.
			if (Math.abs(x[k] - x[i]) > STEP_M + OFF_M || Math.abs(y[k] - y[i]) > STEP_M + OFF_M)
				continue;
			const [ex, ey] = [x[i + 1] - x[i], y[i + 1] - y[i]];
			const dot = dx * ex + dy * ey;
			if (dot >= 0 || dot * dot < 0.49 * (dx * dx + dy * dy) * (ex * ex + ey * ey)) continue;
			if (project(x[k], y[k], x[i], y[i], x[i + 1], y[i + 1]).d2 <= OFF_M * OFF_M) went = i + 1;
		}
		if (went === null) run = 0;
		else {
			if (!run++) turn = Math.floor((went + k) / 2);
			if (run >= BACK_M / STEP_M) return turn - lead;
		}
	}
	return null;
}

/**
 * `line` cut where it turns round, and, where it ends for either reason, at the
 * point from which it only moved about the place.
 */
function toItsEnd(line: Line, before: Line): Line {
	const turn = turnOf(line, before);
	let last = turn === null ? line.x.length - 1 : Math.max(0, turn);
	const stood = line.stood || turn !== null;
	if (stood) {
		for (let k = 0; (last - k) * STEP_M >= 2 * PARK_M; k++) {
			let near = true;
			for (let i = k + 1; near && i <= last; i++)
				near = Math.hypot(line.x[i] - line.x[k], line.y[i] - line.y[k]) <= PARK_M;
			if (near) last = k;
		}
	}
	const cut = (v: number[]) => v.slice(0, last + 1);
	return { x: cut(line.x), y: cut(line.y), t: cut(line.t), stood };
}

/** Nearest point of the segment a-b to p: how far along (0 to 1), and the distance squared. */
function project(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
	const dx = bx - ax;
	const dy = by - ay;
	const l2 = dx * dx + dy * dy;
	const f = l2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
	return { f, d2: (px - ax - f * dx) ** 2 + (py - ay - f * dy) ** 2 };
}

/**
 * Whether the run of fixes through the foot gets as far from it as a trip has to.
 * A phone lying near the road gives a zigzag that is no way.
 */
function getsAway(p: number[][], foot: { i: number; at: number[] }): boolean {
	for (const dir of [1, -1]) {
		let t = foot.at[2];
		for (let i = dir > 0 ? foot.i + 1 : foot.i; i >= 0 && i < p.length; i += dir) {
			if (!droveOn(Math.abs(p[i][2] - t))) break;
			if (Math.hypot(p[i][0] - foot.at[0], p[i][1] - foot.at[1]) >= MIN_TRIP_EXTENT_M) return true;
			t = p[i][2];
		}
	}
	return false;
}

type Fate = 'parted' | 'ended' | 'stayed';

/**
 * Walks `b` beside `a` for the first `n` points of `a`: the point at which b was
 * no longer there, why, and b's clock at the points before it.
 */
function follow(a: Line, b: Line, n: number): { k: number; fate: Fate; t: number[] } {
	const last = b.x.length - 1;
	const t: number[] = [];
	let j = 0;
	let off = 0;
	for (let k = 0; k < n; k++) {
		let best = Infinity;
		let at = j;
		let f = 0;
		for (let q = j; q < Math.min(last, j + 4); q++) {
			const p = project(a.x[k], a.y[k], b.x[q], b.y[q], b.x[q + 1], b.y[q + 1]);
			if (p.d2 < best) [best, at, f] = [p.d2, q, p.f];
		}
		if (best > OFF_M * OFF_M) {
			const pastEnd = Math.hypot(a.x[k] - b.x[last], a.y[k] - b.y[last]) < OFF_M + 1.5 * STEP_M;
			if (j >= last - 1 && off === 0 && pastEnd) return { k, fate: 'ended', t };
			if (++off >= OFF_STEPS) return { k: k - OFF_STEPS + 1, fate: 'parted', t };
			t.push(NaN);
			continue;
		}
		off = 0;
		j = at;
		t.push(b.t[j] + f * (b.t[Math.min(last, j + 1)] - b.t[j]));
		if (j >= last - 1 && f > 0.999 && k < n - 1) return { k: k + 1, fate: 'ended', t };
	}
	return { k: n, fate: off ? 'ended' : 'stayed', t };
}

interface Candidate {
	drive: Drive;
	/** Points of it that are compared. */
	n: number;
	/** Share of the drives still on it at each point. */
	share: number[];
	/** Weight of the drives that stood for good at each point. */
	stood: number[];
	fates: ReturnType<typeof follow>[];
}

/**
 * `drive` as the way, judged by all the others. A drive whose data stop while it
 * is on the way says nothing about the rest: it leaves the count from there on
 * (Kaplan-Meier), so the share only falls where a drive is known to have gone
 * elsewhere or to have stopped.
 */
function judge(drive: Drive, drives: Drive[], maxN: number): Candidate {
	const n = Math.min(drive.on.x.length, maxN);
	const lost = new Array<number>(n + 1).fill(0);
	const unknown = new Array<number>(n + 1).fill(0);
	const stood = new Array<number>(n + 1).fill(0);
	const fates = drives.map((d) => follow(drive.on, d.on, n));
	fates.forEach(({ k, fate }, i) => {
		const { on, weight } = drives[i];
		if (fate === 'parted') lost[k] += weight;
		else if (fate === 'ended' && on.stood) {
			lost[k] += weight;
			stood[k] += weight;
		} else if (fate === 'ended') unknown[k] += weight;
		// Beside it to its last point, and no further itself.
		else if (on.stood && on.x.length - n <= END_SPAN_M / STEP_M) stood[n - 1] += weight;
	});
	const share: number[] = [];
	let left = sum(drives.map((d) => d.weight));
	// As many drives of equal weight as these are worth.
	const worth = left ** 2 / sum(drives.map((d) => d.weight ** 2));
	let s = worth / (worth + DOUBT);
	for (let k = 0; k < n; k++) {
		if (lost[k] > 0) s *= Math.max(0, 1 - lost[k] / left);
		share.push(s);
		left -= lost[k] + unknown[k];
	}
	return { drive, n, share, stood, fates };
}

const sum = (v: number[], from = 0) => {
	let s = 0;
	for (let i = from; i < v.length; i++) s += v[i];
	return s;
};

/** Mean of the middle, without the fastest and the slowest three tenths; null for nothing. */
function trimmedMean(v: number[]): number | null {
	if (!v.length) return null;
	const s = [...v].sort((a, b) => a - b);
	const cut = Math.floor(s.length * 0.3);
	const kept = s.slice(cut, s.length - cut);
	return sum(kept) / kept.length;
}

/**
 * Seconds from the car to each point of the way: the paces of the drives still on
 * it, step by step, times how the car's own pace compares with theirs, fading.
 */
function clock(way: Candidate, kmh: number | null): number[] {
	const pace = (k: number) =>
		trimmedMean(
			way.fates.flatMap(({ k: end, t }) => {
				const dt = k < end ? t[k] - t[k - 1] : NaN;
				return Number.isFinite(dt) ? [dt] : [];
			})
		);
	const usual: number[] = [];
	for (let k = 1; k < way.n; k++) usual.push(pace(k) ?? usual[k - 2] ?? STEP_M / 10);
	const start = trimmedMean(usual.slice(0, 4));
	const ratio =
		kmh && start ? Math.max(0.4, Math.min(3, STEP_M / (Math.max(8, kmh) / 3.6) / start)) : 1;
	const t = [0];
	for (const u of usual) {
		const own = 1 + (ratio - 1) * Math.exp(-t[t.length - 1] / OWN_PACE_S);
		t.push(t[t.length - 1] + Math.max(0.3, u * own));
	}
	return t;
}

/** Between two moments (epoch s) by the clock alone, 0 to 12. */
const hoursApart = (a: number, b: number) => {
	const h = (Math.abs(a - b) / 3600) % 24;
	return Math.min(h, 24 - h);
};

/**
 * The most likely way from the car, up to two others and the places where drives
 * ended; null without an earlier drive. `trail` is the car's own way so far,
 * [lng, lat] from the newest point back.
 */
export function drivenWay(
	tracks: PassTrack[],
	car: {
		lng: number;
		lat: number;
		kmh: number | null;
		horizonS: number;
		/** The way goes this far, metres, however long that takes: a stand on it uses up no road. */
		reachM?: number;
		/** Epoch s. */
		at: number;
		device: DeviceRef | null;
	},
	trail: [number, number][] = []
): DrivenWay | null {
	const { kx, ky, x, y } = plane(car);
	const all: Drive[] = [];
	for (const { serverId, deviceId, first, last, fixes } of tracks) {
		const p: number[][] = [];
		for (let i = 0; i < fixes.length; i += 3) p.push([x(fixes[i]), y(fixes[i + 1]), fixes[i + 2]]);
		// The point of the pass nearest the car, on the segments it was seen passing on.
		let foot: { i: number; at: number[]; d2: number } | null = null;
		for (let i = 0; i + 1 < p.length; i++) {
			const [a, b] = [p[i], p[i + 1]];
			if (b[2] < -1 || a[2] > last - first + 1) continue;
			const { f, d2 } = project(0, 0, a[0], a[1], b[0], b[1]);
			if (!foot || d2 < foot.d2) foot = { i, at: a.map((v, q) => v + f * (b[q] - v)), d2 };
		}
		if (!foot || !getsAway(p, foot)) continue;
		const back = stepLine(foot.at, p.slice(0, foot.i + 1).reverse());
		all.push({
			on: toItsEnd(stepLine(foot.at, p.slice(foot.i + 1)), back),
			back,
			weight:
				(car.device?.serverId === serverId && car.device.deviceId === deviceId ? OWN_WEIGHT : 1) *
				(1 + (HOUR_WEIGHT - 1) * Math.exp(-((hoursApart(first, car.at) / HOUR_SPAN) ** 2)))
		});
	}
	const onward = all.filter((d) => d.on.x.length > 1);
	if (!onward.length) return null;

	// Only drives that came the way the car came: the road beside this one is out.
	const own = stepLine(
		[0, 0, 0],
		trail.map(([lng, lat]) => [x(lng), y(lat), 0])
	);
	const shared = onward.map((d) => follow(own, d.back, own.x.length));
	let drives: Drive[] = [];
	for (const m of SHARED_M) {
		const need = Math.min(m / STEP_M, own.x.length - 1);
		drives = onward.filter((_, i) => shared[i].fate === 'stayed' || shared[i].k >= need);
		if (drives.length >= MIN_SHARED) break;
	}

	// The horizon in points, with room for a car faster than the drives before it.
	const mps = Math.max(
		8,
		(car.kmh ?? 0) / 3.6,
		...drives.map(
			({ on }) => ((on.x.length - 1) * STEP_M) / Math.max(20, on.t[on.t.length - 1] - on.t[0])
		)
	);
	const timeN = Math.ceil((car.horizonS * 1.5 * mps) / STEP_M);
	const reachN = Math.ceil((car.reachM ?? 0) / STEP_M) + 1;
	const maxN = Math.max(timeN, reachN);
	// Longest first: a drive that kept to a judged way to its own end is that way.
	const reach = (d: Drive) => Math.min(maxN, d.on.x.length);
	const ways: Candidate[] = [];
	for (let open = [...drives].sort((a, b) => reach(b) - reach(a)); open.length; ) {
		const way = judge(open[0], drives, maxN);
		ways.push(way);
		open = open.filter((d) => d !== open[0] && way.fates[drives.indexOf(d)].fate === 'parted');
	}
	const longest = (from: Candidate[], worth: (c: Candidate) => number) =>
		from.reduce((best, c) => (worth(c) > worth(best) ? c : best));
	// Chosen over the horizon alone: asking for more road must not turn the way near the car.
	const main = longest(ways, (c) => sum(c.share.slice(0, timeN)));

	const points = (way: Candidate, t: number[], from: number): WayPoint[] => {
		const { on } = way.drive;
		let end = from;
		while (end + 1 < way.n && (t[end] < car.horizonS || end + 1 < reachN)) end++;
		const out: WayPoint[] = [];
		for (let k = from; k <= end; k++) {
			const next = Math.min(k + 1, way.n - 1);
			const step = next > k ? t[next] - t[k] : t[k] - t[k - 1];
			const [a, b] = next > k ? [k, next] : [k - 1, k];
			out.push({
				lon: +(car.lng + on.x[k] / kx).toFixed(7),
				lat: +(car.lat + on.y[k] / ky).toFixed(7),
				speed_kmh: +((STEP_M / step) * 3.6).toFixed(1),
				heading: +degrees(on.x[b] - on.x[a], on.y[b] - on.y[a]).toFixed(1),
				t_s: +t[k].toFixed(1),
				share: +way.share[k].toFixed(3)
			});
		}
		return out;
	};

	const total = sum(drives.map((d) => d.weight));
	let gone = 0;
	const stop = main.stood.slice(0, main.n).findIndex((w) => (gone += w) > STOPPED_SHARE * total);
	// Two points at least: a line needs a direction.
	const cut = stop < 0 ? main : { ...main, n: Math.max(2, stop + 1) };
	const segments = points(cut, clock(main, car.kmh), 0);

	// The rest by the same rule, each from where it leaves the ways already given.
	const branches: DrivenWay['branches'] = [];
	let rest = ways.filter((w) => w !== main);
	const shown = [main];
	while (rest.length && branches.length < MAX_BRANCHES) {
		const leaves = (c: Candidate) =>
			Math.max(...shown.map((s) => follow(s.drive.on, c.drive.on, s.n).k));
		const way = longest(rest, (c) => sum(c.share, leaves(c)));
		const from = leaves(way);
		const share = way.share[Math.min(from + 1, way.n - 1)];
		rest = rest.filter((w) => w !== way);
		const { k: at } = follow(main.drive.on, way.drive.on, main.n);
		if (share < MIN_BRANCH_SHARE || from >= way.n || at >= segments.length) continue;
		const seg = points(way, clock(way, car.kmh), Math.max(0, from - 1));
		if (seg.length < 2) continue;
		shown.push(way);
		branches.push({ at, share: +share.toFixed(3), segments: seg });
	}

	const ends: DrivenWay['ends'] = [];
	const span = END_SPAN_M / STEP_M;
	for (let k = 0; k < segments.length; k += span) {
		const here = main.stood.slice(k, k + span);
		const share = sum(here) / total;
		if (share < MIN_END_SHARE) continue;
		const mid = Math.round(sum(here.map((w, i) => w * (k + i))) / sum(here));
		const p = segments[Math.min(mid, segments.length - 1)];
		ends.push({ lon: p.lon, lat: p.lat, share: +share.toFixed(3) });
	}
	return { source: 'driven', passes: drives.length, segments, branches, ends };
}
