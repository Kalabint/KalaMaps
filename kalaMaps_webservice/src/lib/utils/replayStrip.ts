/**
 * A recorded drive as the route strip reads it: the drive itself is the way
 * ahead, so nothing is predicted. The usual speeds are asked from route-stats a
 * stretch of BLOCK_KM at a time and kept, so playing and scrubbing move the strip
 * without a request.
 */
import { writable, type Readable } from 'svelte/store';
import { createDistanceAxis } from '$lib/utils/feedDistance';
import { buildFlyByState, type Fix, type FlyByState } from '$lib/utils/flybyCorridor';
import type { TrackPoint } from '$lib/utils/follow/trackLod';
import { AHEAD_KM, BACK_KM, stripStats } from '$lib/utils/mapRouteStrip';

export const BLOCK_KM = 10;
/** Least time between two requests, ms: a scrub across a long drive asks no faster. */
export const MIN_GAP_MS = 3000;

/** The drive's fixes with their distance along it (`x`, km). */
export function driveFixes(
	positions: readonly Pick<TrackPoint, 'ts' | 'lat' | 'lng' | 'speed'>[]
): Fix[] {
	const axis = createDistanceAxis();
	return positions.map((p) => {
		const fix = { lon: p.lng, lat: p.lat, kmh: p.speed, t: p.ts };
		return { ...fix, x: axis.push(fix) };
	});
}

/** Index of the first fix for which `past` holds; `fixes.length` for none. */
function firstWhere(fixes: readonly Fix[], past: (f: Fix) => boolean): number {
	let lo = 0;
	let hi = fixes.length;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (past(fixes[mid])) hi = mid;
		else lo = mid + 1;
	}
	return lo;
}

const point = (f: Fix) => ({ km: f.x, kmh: f.kmh, t: f.t, lon: f.lon, lat: f.lat });

/**
 * The drive up to time `ts`, as far back as the strip shows, ending in a point at
 * the playhead with `kmh` (the gauge's speed; between the two fixes without it).
 * Null without a fix.
 */
export function stripAt(
	fixes: readonly Fix[],
	ts: number,
	kmh?: number
): Pick<FlyByState, 'trail' | 'positionKm' | 'speedKmh'> | null {
	if (!fixes.length) return null;
	const t = Math.min(Math.max(ts, fixes[0].t), fixes[fixes.length - 1].t);
	const next = firstWhere(fixes, (f) => f.t > t);
	const a = fixes[next - 1];
	const b = fixes[next] ?? a;
	const share = b.t > a.t ? (t - a.t) / (b.t - a.t) : 0;
	const head = {
		x: a.x + (b.x - a.x) * share,
		kmh: kmh ?? a.kmh + (b.kmh - a.kmh) * share,
		t,
		lon: a.lon + (b.lon - a.lon) * share,
		lat: a.lat + (b.lat - a.lat) * share
	};
	// One fix before the window: the labels interpolate at its start.
	const from = Math.max(0, firstWhere(fixes, (f) => f.x >= head.x - BACK_KM) - 1);
	const trail = [...fixes.slice(from, next).map(point), point(head)];
	return { trail, positionKm: head.x, speedKmh: head.kmh };
}

/** The fixes whose way covers every window of a playhead in block `i`. */
export function blockFixes(fixes: readonly Fix[], i: number): Fix[] {
	const from = firstWhere(fixes, (f) => f.x >= i * BLOCK_KM - BACK_KM);
	const to = firstWhere(fixes, (f) => f.x > (i + 1) * BLOCK_KM + AHEAD_KM);
	// One more at each end, so a long hop across the edge is still on the way.
	return fixes.slice(Math.max(0, from - 1), to + 1);
}

export type BlockStats = Pick<FlyByState, 'positions' | 'edges' | 'error'>;

const NONE: BlockStats = { positions: [], edges: [], error: null };

export interface ReplayStats extends Readable<BlockStats> {
	/** The statistics for the playhead at `km` of `fixes`, time `t`. */
	want(fixes: readonly Fix[], km: number, t: number): void;
	destroy(): void;
}

export function createReplayStats(fetchImpl: typeof fetch = (...a) => fetch(...a)): ReplayStats {
	const store = writable<BlockStats>(NONE);
	let shown = NONE;
	let drive: readonly Fix[] | null = null;
	let cache = new Map<string, BlockStats>();
	let wanted: { key: string; block: number; t: number } | null = null;
	let busy = false;
	let askedAt = -Infinity;
	let timer: ReturnType<typeof setTimeout> | undefined;

	function show(next: BlockStats): void {
		if (next === shown) return;
		shown = next;
		store.set(next);
	}

	async function pump(): Promise<void> {
		clearTimeout(timer);
		if (busy || !drive || !wanted || cache.has(wanted.key)) return;
		const wait = askedAt + MIN_GAP_MS - Date.now();
		if (wait > 0) {
			timer = setTimeout(pump, wait);
			return;
		}
		const { key, block, t } = wanted;
		const into = cache;
		busy = true;
		askedAt = Date.now();
		try {
			const s = await buildFlyByState(blockFixes(drive, block), [], fetchImpl, stripStats({ t }));
			into.set(key, { positions: s.positions, edges: s.edges, error: s.error });
		} catch {
			// No answer: asked again when the playhead next moves.
			return;
		} finally {
			busy = false;
		}
		const now = wanted && cache.get(wanted.key);
		if (now) show(now);
		else void pump();
	}

	return {
		subscribe: store.subscribe,
		want(fixes, km, t) {
			if (fixes !== drive) {
				drive = fixes;
				cache = new Map();
				show(NONE);
			}
			const block = Math.max(0, Math.floor(km / BLOCK_KM));
			const key = `${block}:${stripStats({ t }).hour}`;
			wanted = { key, block, t };
			// Until the answer is there, the last stretch of this drive stays.
			const held = cache.get(key);
			if (held) show(held);
			else if (shown.error) show(NONE);
			void pump();
		},
		destroy() {
			clearTimeout(timer);
			drive = null;
		}
	};
}
