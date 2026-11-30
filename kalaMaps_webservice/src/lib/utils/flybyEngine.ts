/**
 * The fly-by's motion loop, separated from the page that shows it.
 *
 * Feed it live positions; it keeps the trail, keeps /api/predict-path warm, and
 * decides per fix whether to advance along the corridor already loaded or to
 * build a new one. The corridor costs a round trip, the snap costs nothing, so
 * the chart moves at fix rate while the network work stays rare.
 *
 * It exists as a module because two pages need this loop and a copy on each is
 * how they drift apart. Everything here is fed by arguments and stores; nothing
 * reads the DOM, so it runs under vitest.
 */
import { get, writable, type Readable } from 'svelte/store';
import { futurePathData } from '$lib/stores/shared';
import { clearFuturePath, updateFuturePath } from '$lib/utils/future_path.js';
import { KNOTS_TO_KMH } from '$lib/shared/units';
import {
	buildFlyByState,
	emptyState,
	haversineM,
	mergeByTime,
	OFF_CORRIDOR_M,
	rebuildReason,
	snapForward,
	trimTrail,
	type Fix,
	type FlyByState
} from '$lib/utils/flybyCorridor';

/** The fields of a Traccar position this loop reads. */
export interface LivePosition {
	longitude?: number | null;
	latitude?: number | null;
	/** knots, as the socket sends it */
	speed?: number | null;
	course?: number | null;
	fixTime?: string | null;
}

export interface FlyByStatus {
	/** A corridor build is in flight; snaps are skipped rather than queued. */
	building: boolean;
	/** Distance from the corridor at the last snap. */
	offRouteM: number;
}

export interface FlyByEngine extends Readable<FlyByState> {
	/** One live position. A fixTime already held is ignored. */
	tick(p: LivePosition | null | undefined): void;
	/** Drop trail, corridor, snap index and prediction. Use when the device changes. */
	reset(): void;
	/**
	 * Fixes from a live-bridge batch: the window before this engine started, or
	 * the fixes sent while the page was away. Merged with the held fixes by fix
	 * time (a hole in the middle fills, a fix already held is dropped), and the
	 * corridor is rebuilt on them at once, or right after a build in flight: a
	 * parked device sends no tick to wait for.
	 */
	seed(history: LivePosition[]): void;
	/** Stop following the prediction store. */
	destroy(): void;
	status: Readable<FlyByStatus>;
}

export interface FlyByOptions {
	/**
	 * Extra route-stats body fields for each rebuild, read at rebuild time with the
	 * newest fix (so an hour slice follows the fix clock, not the wall clock).
	 */
	statsBody?: (fix: Fix) => Record<string, unknown>;
}

export function createFlyBy(opts: FlyByOptions = {}): FlyByEngine {
	const state = writable<FlyByState>(emptyState());
	const status = writable<FlyByStatus>({ building: false, offRouteM: 0 });

	let fixes: Fix[] = [];
	let lastBuiltAt: Fix | null = null;
	let snapIdx = 0;
	let lastFixT = 0;
	let lastForcedT = 0;
	let building = false;
	/** Seeded fixes arrived while a build ran on the fixes before them. */
	let seededMidBuild = false;

	function reset(): void {
		fixes = [];
		lastBuiltAt = null;
		snapIdx = 0;
		lastFixT = 0;
		lastForcedT = 0;
		building = false;
		seededMidBuild = false;
		state.set(emptyState());
		status.set({ building: false, offRouteM: 0 });
		clearFuturePath();
	}

	async function rebuild(fix: Fix): Promise<void> {
		building = true;
		status.update((s) => ({ ...s, building: true }));
		try {
			// future_path.js stores segments as [from, to] pairs with the step's speed;
			// the path is their starts plus the final end, and the speeds go with it.
			const segs = get(futurePathData);
			const ahead: [number, number][] = segs.length
				? [
						...segs.map((s) => [s.path[0][0], s.path[0][1]] as [number, number]),
						[segs[segs.length - 1].path[1][0], segs[segs.length - 1].path[1][1]] as [number, number]
					]
				: [];
			const next = await buildFlyByState(
				trimTrail(fixes),
				ahead,
				fetch,
				opts.statsBody?.(fix),
				segs.map((s) => s.speed_kmh)
			);
			if (next.corridor || next.error) {
				state.set(next);
				lastBuiltAt = fix;
				// The builder thins the trail and the prediction separately so the
				// junction survives as an index; deriving it from the ahead length here
				// was off by however many points the thinning merged across it.
				snapIdx = next.positionIdx;
			}
		} finally {
			building = false;
			status.update((s) => ({ ...s, building: false }));
			if (seededMidBuild && fixes.length) {
				seededMidBuild = false;
				void rebuild(fixes[fixes.length - 1]);
			}
		}
	}

	function toFix(p: LivePosition): Fix {
		return {
			lon: p.longitude as number,
			lat: p.latitude as number,
			kmh: (p.speed ?? 0) * KNOTS_TO_KMH,
			t: p.fixTime ? Date.parse(p.fixTime) : Date.now()
		};
	}

	function seed(history: LivePosition[]): void {
		const merged = mergeByTime(
			fixes,
			history.filter((p) => p.longitude != null && p.latitude != null).map(toFix)
		);
		if (merged.length === fixes.length) return;
		fixes = trimTrail(merged);
		// A build in flight was started on the fixes before this batch; its trail
		// would lack the batch until the next REFRESH_M of travel.
		if (building) seededMidBuild = true;
		else void rebuild(fixes[fixes.length - 1]);
	}

	// A new prediction that leaves the corridor ahead of the device means the
	// chart is priced on a road the map no longer predicts: rebuild on it now
	// rather than after REFRESH_M of travel.
	const unsubPrediction = futurePathData.subscribe((segs) => {
		const cur = get(state);
		if (building || !cur.corridor || !segs.length || !fixes.length) return;
		const ahead = cur.coords.slice(snapIdx);
		if (ahead.length < 2) return;
		const aheadM = cur.cumM[cur.cumM.length - 1] - cur.cumM[snapIdx];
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
		const t = p.fixTime ? Date.parse(p.fixTime) : Date.now();
		if (t === lastFixT) return;
		lastFixT = t;
		// Already held: a bridge batch can bring the fix before the socket does.
		const newest = fixes.length ? fixes[fixes.length - 1].t : -Infinity;
		if (t <= newest && fixes.some((f) => f.t === t)) return;

		const fix: Fix = {
			lon: p.longitude,
			lat: p.latitude,
			kmh: (p.speed ?? 0) * KNOTS_TO_KMH,
			t
		};
		fixes = trimTrail([...fixes, fix]);

		updateFuturePath({
			longitude: p.longitude,
			latitude: p.latitude,
			course: p.course ?? undefined,
			speed: p.speed ?? undefined
		});

		const cur = get(state);
		const moved = lastBuiltAt
			? haversineM(lastBuiltAt.lon, lastBuiltAt.lat, fix.lon, fix.lat)
			: Infinity;
		const snap = cur.corridor ? snapForward(cur.coords, cur.cumM, fix.lon, fix.lat, snapIdx) : null;
		const reason = rebuildReason({
			hasCorridor: cur.corridor !== null,
			movedM: moved,
			offM: snap?.offM ?? null,
			sinceForcedMs: t - lastForcedT
		});

		if (!building && reason) {
			if (reason === 'off-corridor') lastForcedT = t;
			status.update((s) => ({ ...s, offRouteM: snap?.offM ?? 0 }));
			void rebuild(fix);
		} else if (snap) {
			snapIdx = snap.idx;
			status.update((s) => ({ ...s, offRouteM: snap.offM }));
			state.update((s) => ({
				...s,
				positionKm: snap.km,
				speedKmh: fix.kmh,
				trail: [...s.trail, { km: snap.km, kmh: fix.kmh, t: fix.t, lon: fix.lon, lat: fix.lat }]
			}));
		}
	}

	return {
		subscribe: state.subscribe,
		status: { subscribe: status.subscribe },
		tick,
		reset,
		seed,
		destroy: unsubPrediction
	};
}
