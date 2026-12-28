import { writable } from 'svelte/store';
import type { TrackPoint } from '$lib/utils/follow/trackLod';
import { fetchDriveTrack, tripReplayUrl } from '$lib/utils/tripReplayApi';

/**
 * Point-route selection: the ONE trip a clicked track point belongs to.
 *
 * The MVT tile carries deviceid + fixtime per feature, so the click already
 * identifies the point. What it does not carry is the trip's extent, so
 * /api/trip-replay/<id>/extent resolves it (server-side: the drive of the list,
 * else the run between two silences) and returns the trip's totals with it. The
 * track is then ONE fetch of that window at the finest tier. The data quality is
 * asked beside it and holds nothing back.
 *
 * No LOD, deliberately. A trip is already bounded — cut at TRIP_GAP_S, p99 is
 * ~4k fixes — so the skeleton-plus-viewport-patch machinery /trip-replay needs
 * for a whole history buys nothing here, and it cost the two defects this page
 * shipped with: a line drawn from 3 points across a 20 km trip, and totals
 * derived from those 3 points (avg 96 km/h against max 78). The response is
 * bounded server-side instead: queryLodTrack steps the tier down if the window
 * exceeds WINDOW_ROW_CAP, so a long travel day comes back coarser rather
 * than as a multi-MB dump.
 *
 * Caveat inherited from the tile: the pruned MVT query dedupes per snapped cell
 * with `ORDER BY timestamp DESC`, so on a repeatedly-driven road the feature's
 * timestamp is the MOST RECENT pass through that cell, not necessarily the pass
 * the user meant. The device is exact; the day is exact only where the device
 * passed once.
 */

export type { TrackPoint };
import type { TripQuality } from '$lib/utils/tripQuality';
import type { ViewportManager } from '$lib/utils/viewport/ViewportManager';

export type PointRouteStats = {
	deviceId: number;
	serverId: string;
	from: number;
	to: number;
	/** wall-clock span of the trip */
	durationS: number;
	/** time with speed above the server's MOVING_KMH */
	movingS: number;
	distanceKm: number;
	avgKmh: number;
	avgMovingKmh: number;
	maxKmh: number;
	points: number;
	/** Raw-fix quality of the same window; null when too few fixes, or not there with the track. */
	quality: TripQuality | null;
	/** LOD tier the track came back at, e.g. "8m"; coarser than the finest when over the row cap. */
	detail: string;
};

export const pointRoutePath = writable<TrackPoint[]>([]);
export const pointRouteStats = writable<PointRouteStats | null>(null);
export const pointRouteLoading = writable(false);
export const pointRouteError = writable<string | null>(null);
/**
 * The quality of the open trip when it arrived after the card. Its own store: a
 * changed pointRouteStats is a new trip to the pages that draw it.
 */
export const pointRouteLateQuality = writable<TripQuality | null>(null);

/** A gap this long ends a trip (a stop, not a pause at a light). */
export const TRIP_GAP_S = 15 * 60;

/** In-flight request; a second click aborts the first rather than racing it. */
let inflight: AbortController | null = null;
/** The newest selection: a quality that answers after it was made is an older trip's. */
let newest: AbortController | null = null;

export function destroyPointRoute(): void {
	inflight?.abort();
	inflight = null;
}

export function clearPointRoute(): void {
	pointRoutePath.set([]);
	pointRouteStats.set(null);
	pointRouteLateQuality.set(null);
	pointRouteError.set(null);
}

/**
 * Resolve the trip containing (deviceId, tsSeconds) and load it.
 * tsSeconds is the MVT feature's `timestamp` property (epoch seconds).
 */
export async function selectPointRoute(
	deviceId: number,
	serverId: string,
	tsSeconds: number
): Promise<void> {
	inflight?.abort();
	const ctl = new AbortController();
	inflight = newest = ctl;

	const atMs = tsSeconds * 1000;
	pointRouteLoading.set(true);
	pointRouteError.set(null);
	try {
		const extentRes = await fetch(
			tripReplayUrl(deviceId, serverId, '/extent', {
				at: new Date(atMs).toISOString(),
				gap_s: String(TRIP_GAP_S),
				quality: '0'
			}),
			{ cache: 'no-store', signal: ctl.signal }
		);
		if (!extentRes.ok) throw new Error(`trip-extent ${extentRes.status}`);
		const meta: {
			extent: { from: string; to: string } | null;
			stats: Omit<PointRouteStats, 'deviceId' | 'serverId' | 'from' | 'to' | 'quality'> | null;
		} = await extentRes.json();
		if (!meta.extent || !meta.stats) {
			clearPointRoute();
			pointRouteError.set('No trip around this point');
			return;
		}

		const from = Date.parse(meta.extent.from);
		const to = Date.parse(meta.extent.to);
		let quality: TripQuality | null = null;
		let shown = false;
		void fetchQuality(deviceId, serverId, meta.extent, ctl.signal).then((q) => {
			if (newest !== ctl) return;
			if (shown) pointRouteLateQuality.set(q);
			else quality = q;
		});
		const track = await fetchDriveTrack(deviceId, serverId, from, to, ctl.signal);

		pointRouteLateQuality.set(null);
		pointRouteStats.set({
			deviceId,
			serverId,
			from,
			to,
			...meta.stats,
			quality,
			detail: track.detail
		});
		shown = true;
		pointRoutePath.set(track.positions);
	} catch (e) {
		// An abort is a newer click superseding this one — leave its state alone.
		if (e instanceof Error && e.name === 'AbortError') return;
		clearPointRoute();
		pointRouteError.set(e instanceof Error ? e.message : 'Lookup failed');
	} finally {
		if (inflight === ctl) {
			inflight = null;
			pointRouteLoading.set(false);
		}
	}
}

/** The window's data quality; null where there is none to show, also on a failure. */
async function fetchQuality(
	deviceId: number,
	serverId: string,
	window: { from: string; to: string },
	signal: AbortSignal
): Promise<TripQuality | null> {
	try {
		const res = await fetch(tripReplayUrl(deviceId, serverId, '/quality', window), {
			cache: 'no-store',
			signal
		});
		return res.ok ? (await res.json()).quality : null;
	} catch {
		return null;
	}
}

/**
 * Framing for a trip opened from a link (TripLinks): the drive was asked for, so
 * its bounds become the camera, through the ViewportManager. A trip the user
 * clicked on the map is already in view and is never framed. The returned
 * function frames once, the first time the trip and the viewport are both there,
 * in whichever order they arrive; call it from a reactive statement.
 *
 * The fit waits for the canvas to stop resizing (the band mounts with the trip),
 * and is the map canvas's: MapShell shrinks the canvas by the panel (left)
 * and the band (bottom), so the ViewportManager's uniform padding already lands
 * the trip in the visible part.
 *
 * The framing counts as asked for when the link opened (the first call that has
 * the viewport), so a camera the user moves while the trip loads is kept.
 */
export function createDriveFramer(): (
	vm: ViewportManager | null,
	stats: PointRouteStats | null,
	path: TrackPoint[]
) => void {
	let done = false;
	let since: number | undefined;
	return (vm, stats, path) => {
		if (done || !vm) return;
		since ??= vm.userMoveCount;
		if (!stats || path.length < 2) return;
		done = true;
		frameTrack(vm, path, 0, since);
	};
}

/**
 * Fits the camera to a track's bounds once the canvas has settled, through the
 * ViewportManager. `margin` widens the bounds by that share of their span on
 * each side. `since`: the viewport's userMoveCount when the framing was asked
 * for (see fitBoundsSettled), by default now.
 */
export function frameTrack(
	vm: ViewportManager,
	path: TrackPoint[],
	margin = 0,
	since?: number
): void {
	frameTracks(vm, [path], margin, since);
}

/** frameTrack over several tracks: one fit over their union. */
export function frameTracks(
	vm: ViewportManager,
	paths: TrackPoint[][],
	margin = 0,
	since?: number
): void {
	let [w, e, s, n] = [Infinity, -Infinity, Infinity, -Infinity];
	for (const path of paths)
		for (const p of path) {
			if (p.lng < w) w = p.lng;
			if (p.lng > e) e = p.lng;
			if (p.lat < s) s = p.lat;
			if (p.lat > n) n = p.lat;
		}
	if (w > e) return;
	const dx = (e - w) * margin;
	const dy = (n - s) * margin;
	vm.fitBoundsSettled(
		[
			[w - dx, s - dy],
			[e + dx, n + dy]
		],
		{},
		since
	);
}
