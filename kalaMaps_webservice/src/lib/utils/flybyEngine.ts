/**
 * The fly-by's motion loop, separated from the page that shows it.
 *
 * Feed it live positions; it keeps the trail, keeps /api/predict-path warm, and
 * decides per fix whether the corridor priced so far is still good or needs a
 * rebuild. The cursor is not placed by the corridor: every fix carries its own x,
 * the distance driven read from the feed (feedDistance.ts), so the chart moves at
 * fix rate whether or not a rebuild is running, a rebuild never moves it, and a
 * car that reverses or turns on the spot cannot run it backwards.
 *
 * What the pages draw per frame comes from `playback`, which turns the fixes
 * into a smooth cursor (flybyPlayback.ts); the store holds the fixes themselves.
 *
 * It exists as a module because two pages need this loop and a copy on each is
 * how they drift apart. Both show one engine (liveFollow.ts), so trail, corridor
 * and cursor survive the switch between them. Everything here is fed by arguments and stores; nothing
 * reads the DOM, so it runs under vitest.
 */
import { get, writable, type Readable } from 'svelte/store';
import { futurePathData } from '$lib/stores/shared';
import { clearFuturePath, updateFuturePath } from '$lib/utils/future_path.js';
import { KNOTS_TO_KMH } from '$lib/shared/units';
import {
	buildFlyByState,
	corridorEndKm,
	drivenKm,
	emptyState,
	haversineM,
	offAheadM,
	AHEAD_BACK_M,
	MIN_CORRIDOR_KM,
	OFF_CORRIDOR_COOLDOWN_MS,
	OFF_CORRIDOR_M,
	REFRESH_M,
	SHORT_AHEAD_M,
	rebuildReason,
	trimTrail,
	usablePrediction,
	NO_TRACK,
	type Fix,
	type FlyByState
} from '$lib/utils/flybyCorridor';
import { DEFAULT_COL_M } from '$lib/components/insights/flyby';
import {
	counterOf,
	pickSource,
	stepKm,
	type DistancePoint,
	type DistanceSource
} from '$lib/utils/feedDistance';
import { createPlayback, type Playback } from '$lib/utils/flybyPlayback';

/** The fields of a Traccar position this loop reads. */
export interface LivePosition {
	longitude?: number | null;
	latitude?: number | null;
	/** knots, as the socket sends it */
	speed?: number | null;
	course?: number | null;
	fixTime?: string | null;
	/** Every fix of the update, this one last (TraccarPosition). */
	fixes?: LivePosition[];
	/**
	 * Traccar's attributes: the distance counters (tripOdometer, odometer,
	 * totalDistance, metres) give the axis. A fix with no `attributes` at all (the
	 * live bridge strips them) does not choose the source and is stepped by the
	 * great-circle distance.
	 */
	attributes?: Record<string, unknown> | null;
}

export interface FlyByStatus {
	/** A corridor build is in flight; fixes keep flowing meanwhile. */
	building: boolean;
	/** Distance from the corridor ahead at the last fix; 0 when there is none. */
	offRouteM: number;
}

export interface FlyByEngine extends Readable<FlyByState> {
	/** One live position. A fixTime already held is ignored. */
	tick(p: LivePosition | null | undefined): void;
	/** Drop trail, corridor and prediction. Use when the device changes. */
	reset(): void;
	/**
	 * Fixes from a live-bridge batch: the window before this engine started, or
	 * the fixes sent while the page was away. Merged with the held fixes by fix
	 * time (a hole in the middle fills, a fix already held is dropped), and the
	 * corridor is rebuilt on them at once, or right after a build in flight: a
	 * parked device sends no tick to wait for.
	 */
	seed(history: LivePosition[]): void;
	/**
	 * A page shows the engine and wants `statsBody`'s statistics; a corridor asked
	 * with others is rebuilt at once, the old one staying until the new one is there.
	 * Returns the detach, after which nothing is requested on the engine's own
	 * account. A detach that a later attach overtook does nothing.
	 */
	attach(statsBody?: FlyByOptions['statsBody']): () => void;
	/** The device the trail belongs to (a deviceRefKey), as the feed last set it. */
	device: string | null;
	/** The newest held fix's time, epoch ms; null when nothing is held. */
	readonly newestT: number | null;
	/** How often reset() ran: whether state derived from the trail still belongs to it. */
	readonly resets: number;
	/** Stop following the prediction store. */
	destroy(): void;
	status: Readable<FlyByStatus>;
	/** The smooth cursor over the fixes, to be sampled once per frame. */
	playback: Playback;
	/** Which distance the axis is read from; null before the first fix that names one. */
	readonly source: DistanceSource | null;
}

export interface FlyByOptions {
	/**
	 * Extra route-stats body fields for each rebuild, read at rebuild time with the
	 * newest fix (so an hour slice follows the fix clock, not the wall clock).
	 */
	statsBody?: (fix: Fix) => Record<string, unknown>;
	/** Local clock for fix arrival, ms; performance.now by default. */
	clock?: () => number;
}

/** A fix before it has an x. */
interface RawFix {
	lon: number;
	lat: number;
	kmh: number;
	t: number;
	/** The followed counter, metres; null when absent. */
	v: number | null;
}
type HeldFix = RawFix & Fix;

const defaultClock = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/**
 * `held` plus `incoming` as one list ascending by t, each new fix given an x.
 * A new fix continues from its predecessor by stepKm; one before every held fix
 * is placed backwards from the first held; one inside a hole is clamped so it
 * cannot pass the held fix after it. Held fixes keep their x, so the cursor
 * never moves because history arrived.
 */
export function placeFixes(held: readonly HeldFix[], incoming: readonly RawFix[]): HeldFix[] {
	const have = new Set(held.map((f) => f.t));
	const fresh: RawFix[] = [];
	for (const f of incoming) {
		if (have.has(f.t)) continue;
		have.add(f.t);
		fresh.push(f);
	}
	if (!fresh.length) return held.slice();
	const pt = (r: RawFix): DistancePoint => ({ lon: r.lon, lat: r.lat, v: r.v });
	// The usual case, one fix newer than all held: nothing to sort.
	const last = held[held.length - 1];
	if (last && fresh.length === 1 && fresh[0].t > last.t)
		return [...held, { ...fresh[0], x: last.x + stepKm(pt(last), pt(fresh[0])) }];
	type Slot = { f: RawFix; x: number | null; added: boolean };
	const slots: Slot[] = [
		...held.map((f): Slot => ({ f, x: f.x, added: false })),
		...fresh.map((f): Slot => ({ f, x: null, added: true }))
	].sort((a, b) => a.f.t - b.f.t);
	const firstHeld = slots.findIndex((s) => s.x !== null);
	if (firstHeld < 0) slots[0].x = 0;
	// Before the first held fix: backwards from it.
	for (let i = Math.max(0, firstHeld) - 1; i >= 0; i--)
		slots[i].x = slots[i + 1].x! - stepKm(pt(slots[i].f), pt(slots[i + 1].f));
	for (let i = 1; i < slots.length; i++)
		if (slots[i].x === null)
			slots[i].x = slots[i - 1].x! + stepKm(pt(slots[i - 1].f), pt(slots[i].f));
	// A fix in a hole must not pass the held fix after it.
	let bound = Infinity;
	for (let i = slots.length - 1; i >= 0; i--) {
		if (slots[i].added && slots[i].x! > bound) slots[i].x = bound;
		bound = Math.min(bound, slots[i].x!);
	}
	return slots.map((s) => ({ ...s.f, x: s.x! }));
}

export function createFlyBy(opts: FlyByOptions = {}): FlyByEngine {
	const state = writable<FlyByState>(emptyState());
	const status = writable<FlyByStatus>({ building: false, offRouteM: 0 });
	const clock = opts.clock ?? defaultClock;
	const playback = createPlayback();

	let fixes: HeldFix[] = [];
	let source: DistanceSource | null = null;
	/** The x the corridor was last built at. */
	let lastBuiltX: number | null = null;
	let lastBuiltT = 0;
	/** drivenKm of the trail the last build was given. */
	let lastBuiltDrivenKm = 0;
	let lastForcedT = 0;
	let building = false;
	/** Seeded fixes arrived while a build ran on the fixes before them. */
	let seededMidBuild = false;
	/** The running build started without a prediction, and whether a usable one has arrived since. */
	let buildingAhead = false;
	let predictedMidBuild = false;
	let statsBody = opts.statsBody;
	/** The statsBody of the newest build. */
	let askedWith = statsBody;
	/** Numbers the builds: only the newest may publish. */
	let gen = 0;
	/** The newest attach; null once it detached. */
	let attached: symbol | null = Symbol();
	let resets = 0;

	function reset(): void {
		fixes = [];
		source = null;
		lastBuiltX = null;
		lastBuiltT = 0;
		lastBuiltDrivenKm = 0;
		lastForcedT = 0;
		building = false;
		seededMidBuild = false;
		predictedMidBuild = false;
		gen++;
		resets++;
		playback.reset();
		state.set(emptyState());
		status.set({ building: false, offRouteM: 0 });
		clearFuturePath();
	}

	/** The fixes as the state's live part: trail, newest position and speed. */
	function live(s: FlyByState): FlyByState {
		const last = fixes[fixes.length - 1];
		return {
			...s,
			trail: fixes.map((f) => ({ km: f.x, kmh: f.kmh, t: f.t, lon: f.lon, lat: f.lat })),
			positionKm: last ? last.x : 0,
			speedKmh: last ? last.kmh : 0
		};
	}

	/** predict-path's path as future_path.js holds it, one vertex list. */
	function predictedPath(): [number, number][] {
		// Stored as [from, to] pairs with the step's speed: the path is their starts
		// plus the final end.
		const segs = get(futurePathData);
		if (!segs.length) return [];
		const end = segs[segs.length - 1].path[1];
		return [...segs.map((s) => [s.path[0][0], s.path[0][1]] as [number, number]), [end[0], end[1]]];
	}

	/** Whether a build now would have a predicted stretch: the path starts at the newest fix. */
	function hasUsablePrediction(): boolean {
		const last = fixes[fixes.length - 1];
		return usablePrediction([[last.lon, last.lat]], predictedPath()).length > 0;
	}

	async function rebuild(fix: Fix): Promise<void> {
		const mine = ++gen;
		building = true;
		askedWith = statsBody;
		buildingAhead = hasUsablePrediction();
		predictedMidBuild = false;
		const driven = drivenKm(get(state).trail);
		status.update((s) => ({ ...s, building: true }));
		try {
			const next = await buildFlyByState(
				trimTrail(fixes),
				predictedPath(),
				fetch,
				statsBody?.(fix),
				// The speeds go with the path, step by step.
				get(futurePathData).map((s) => s.speed_kmh)
			);
			if (mine === gen && (next.corridor || next.error)) {
				// The corridor is priced; where the device is does not depend on it.
				state.set(live(next));
				lastBuiltX = fix.x;
				lastBuiltT = fix.t;
				lastBuiltDrivenKm = driven;
			}
		} finally {
			// A build overtaken (other statistics, a reset) leaves the flags to its successor.
			if (mine === gen) {
				building = false;
				status.update((s) => ({ ...s, building: false }));
				if ((seededMidBuild || predictedMidBuild) && attached && fixes.length) {
					seededMidBuild = false;
					void rebuild(fixes[fixes.length - 1]);
				}
			}
		}
	}

	function toRaw(p: LivePosition): RawFix {
		// The first fix that carries attributes names the source for the follow.
		if (source === null && p.attributes != null) source = pickSource(p.attributes);
		return {
			lon: p.longitude as number,
			lat: p.latitude as number,
			kmh: (p.speed ?? 0) * KNOTS_TO_KMH,
			t: p.fixTime ? Date.parse(p.fixTime) : Date.now(),
			v: source ? counterOf(source, p.attributes) : null
		};
	}

	function seed(history: LivePosition[]): void {
		const valid = history.filter((p) => p.longitude != null && p.latitude != null);
		// Order matters for naming the source: the oldest fix with attributes.
		const raws = valid.map(toRaw).sort((a, b) => a.t - b.t);
		const merged = placeFixes(fixes, raws);
		if (merged.length === fixes.length) return;
		fixes = trimTrail(merged);
		playback.seed(fixes.map((f) => ({ t: f.t, x: f.x, kmh: f.kmh })));
		state.update(live);
		// A build in flight was started on the fixes before this batch; its trail
		// would lack the batch until the next REFRESH_M of travel.
		if (building) seededMidBuild = true;
		else void rebuild(fixes[fixes.length - 1]);
	}

	// A new prediction that leaves the corridor ahead of the device means the
	// chart is priced on a road the map no longer predicts: rebuild on it now
	// rather than after REFRESH_M of travel. The same for the first one, when what
	// is on screen (or being built) has no predicted stretch: a device standing or
	// slow would not get there for a long while.
	const unsubPrediction = futurePathData.subscribe((segs) => {
		const cur = get(state);
		if (!attached || !segs.length || !fixes.length) return;
		if (building) {
			if (!buildingAhead && hasUsablePrediction()) predictedMidBuild = true;
			return;
		}
		if (cur.predictionFromKm === null) {
			if (hasUsablePrediction()) void rebuild(fixes[fixes.length - 1]);
			return;
		}
		if (!cur.corridor) return;
		const xM = fixes[fixes.length - 1].x * 1000;
		const ahead = cur.coords.filter((_, i) => cur.cumM[i] >= xM - AHEAD_BACK_M);
		if (ahead.length < 2) return;
		const aheadM = cur.cumM[cur.cumM.length - 1] - xM;
		// The strip would run out of history before the next rebuild by travel.
		if (aheadM < SHORT_AHEAD_M) {
			const predictedM = segs.reduce(
				(m, { path: [a, b] }) => m + haversineM(a[0], a[1], b[0], b[1]),
				0
			);
			if (predictedM > aheadM + REFRESH_M) {
				void rebuild(fixes[fixes.length - 1]);
				return;
			}
		}
		let run = 0;
		for (const seg of segs) {
			const [a, b] = seg.path;
			run += haversineM(a[0], a[1], b[0], b[1]);
			if (run > aheadM) break;
			let near = Infinity;
			for (const c of ahead) near = Math.min(near, haversineM(c[0], c[1], b[0], b[1]));
			if (near > OFF_CORRIDOR_M) {
				void rebuild(fixes[fixes.length - 1]);
				return;
			}
		}
	});

	function tick(p: LivePosition | null | undefined): void {
		if (!p || p.longitude == null || p.latitude == null) return;
		// Already held: a bridge batch can bring a fix before the socket does.
		const raws = (p.fixes ?? [p])
			.filter((f) => f.longitude != null && f.latitude != null)
			.map(toRaw)
			.filter((raw) => !fixes.some((f) => f.t === raw.t));
		if (!raws.length) return;
		const merged = placeFixes(fixes, raws);
		const arrived = clock();
		for (const raw of raws) {
			const at = merged.find((f) => f.t === raw.t)!;
			playback.push({ t: at.t, x: at.x, kmh: at.kmh }, arrived);
		}
		const fix = merged.find((f) => f.t === raws[raws.length - 1].t)!;
		fixes = trimTrail(merged);
		state.update(live);
		if (fix !== merged[merged.length - 1]) return; // a late fix of the past

		updateFuturePath(
			{
				longitude: p.longitude,
				latitude: p.latitude,
				course: p.course ?? undefined,
				speed: p.speed ?? undefined,
				ignition: typeof p.attributes?.ignition === 'boolean' ? p.attributes.ignition : undefined
			},
			engine.device
		);

		const cur = get(state);
		const withPrediction = cur.corridor !== null && cur.predictionFromKm !== null;
		const offM = withPrediction ? offAheadM(cur.coords, cur.cumM, fix.x, fix.lon, fix.lat) : null;
		let reason = rebuildReason({
			hasCorridor: cur.corridor !== null,
			movedKm: lastBuiltX === null ? Infinity : fix.x - lastBuiltX,
			offM,
			sinceForcedMs: fix.t - lastForcedT,
			pastEnd: withPrediction && fix.x > corridorEndKm(cur.corridor!)
		});
		// A build that came back without a corridor (not enough track, an error) is
		// not asked again at every fix: a parked car sends 10 a second. It waits for
		// REFRESH_M of travel, or the cooldown, past the attempt. Short of track is
		// different, the progress bar being full then: the fix that brings the trail
		// to MIN_CORRIDOR_KM asks, and past it every DEFAULT_COL_M of travel does.
		if (
			reason === 'first' &&
			lastBuiltX !== null &&
			fix.t - lastBuiltT < OFF_CORRIDOR_COOLDOWN_MS
		) {
			const longEnough = drivenKm(cur.trail) >= MIN_CORRIDOR_KM;
			const retryM = cur.error !== NO_TRACK ? REFRESH_M : longEnough ? DEFAULT_COL_M : Infinity;
			const reachedMin = longEnough && lastBuiltDrivenKm < MIN_CORRIDOR_KM;
			// Less a millimetre: x is a sum of steps.
			if (!reachedMin && (fix.x - lastBuiltX) * 1000 < retryM - 0.001) reason = null;
		}
		status.update((s) => ({ ...s, offRouteM: offM ?? 0 }));
		if (!building && reason) {
			if (reason === 'off-corridor' || reason === 'past-end') lastForcedT = fix.t;
			void rebuild(fix);
		}
	}

	function attach(wanted?: FlyByOptions['statsBody']): () => void {
		const mine = (attached = Symbol());
		statsBody = wanted;
		// Other statistics, or a batch whose rebuild the detach held back.
		const heldBack = (seededMidBuild || predictedMidBuild) && !building;
		if (fixes.length && (askedWith !== statsBody || heldBack)) {
			seededMidBuild = false;
			void rebuild(fixes[fixes.length - 1]);
		}
		return () => {
			if (attached === mine) attached = null;
		};
	}

	const engine: FlyByEngine = {
		subscribe: state.subscribe,
		status: { subscribe: status.subscribe },
		tick,
		reset,
		seed,
		attach,
		device: null,
		get newestT() {
			return fixes.length ? fixes[fixes.length - 1].t : null;
		},
		get resets() {
			return resets;
		},
		destroy: unsubPrediction,
		playback,
		get source() {
			return source;
		}
	};
	return engine;
}
