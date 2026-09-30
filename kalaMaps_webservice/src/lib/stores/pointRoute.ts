import { writable } from 'svelte/store';
import type { TrackPoint } from '$lib/utils/follow/trackLod';

/**
 * Point-route selection: the ONE trip a clicked track point belongs to.
 *
 * The MVT tile carries deviceid + fixtime per feature, so the click already
 * identifies the point. What it does not carry is the trip's extent, so
 * /api/trip-replay/<id>/extent resolves it (server-side, against full-detail
 * fixtimes) and returns the trip's totals with it. The track is then ONE fetch
 * of that window at the finest tier.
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
	/** Raw-fix quality of the same window; null when too few fixes. */
	quality: TripQuality | null;
	/** LOD tier the track came back at, e.g. "8m"; coarser than the finest when over the row cap. */
	detail: string;
};

export const pointRoutePath = writable<TrackPoint[]>([]);
export const pointRouteStats = writable<PointRouteStats | null>(null);
export const pointRouteLoading = writable(false);
export const pointRouteError = writable<string | null>(null);

/** A gap this long ends a trip (a stop, not a pause at a light). */
export const TRIP_GAP_S = 15 * 60;
/**
 * "Finest tier, whatever the ladder is" — resolvePrunedTier picks the finest
 * tier whose min_zoom <= zoom, so this tracks a re-tiering without an edit here.
 */
const TRIP_ZOOM = 24;

/** In-flight request; a second click aborts the first rather than racing it. */
let inflight: AbortController | null = null;

/**
 * `/api/trip-replay/<id>[<sub>]?<params>[&server=]` — one builder for the track
 * endpoint and its /extent sibling, so the optional ?server= cannot end up on the
 * wrong side of a subpath.
 */
function apiUrl(
	deviceId: number,
	serverId: string,
	sub: '' | '/extent',
	params: Record<string, string>
): string {
	const qs = new URLSearchParams(params);
	if (serverId) qs.set('server', serverId);
	return `/api/trip-replay/${deviceId}${sub}?${qs}`;
}

export function destroyPointRoute(): void {
	inflight?.abort();
	inflight = null;
}

export function clearPointRoute(): void {
	pointRoutePath.set([]);
	pointRouteStats.set(null);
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
	inflight = ctl;

	const atMs = tsSeconds * 1000;
	pointRouteLoading.set(true);
	pointRouteError.set(null);
	try {
		const extentRes = await fetch(
			apiUrl(deviceId, serverId, '/extent', {
				at: new Date(atMs).toISOString(),
				gap_s: String(TRIP_GAP_S)
			}),
			{ cache: 'no-store', signal: ctl.signal }
		);
		if (!extentRes.ok) throw new Error(`trip-extent ${extentRes.status}`);
		const meta: {
			extent: { from: string; to: string } | null;
			stats: Omit<PointRouteStats, 'deviceId' | 'serverId' | 'from' | 'to' | 'quality'> | null;
			quality: PointRouteStats['quality'];
		} = await extentRes.json();
		if (!meta.extent || !meta.stats) {
			clearPointRoute();
			pointRouteError.set('No trip around this point');
			return;
		}

		const from = Date.parse(meta.extent.from);
		const to = Date.parse(meta.extent.to);
		// Pad by a second so the boundary fixes fall inside the window.
		const trackRes = await fetch(
			apiUrl(deviceId, serverId, '', {
				from: new Date(from - 1000).toISOString(),
				to: new Date(to + 1000).toISOString(),
				zoom: String(TRIP_ZOOM)
			}),
			{ cache: 'no-store', signal: ctl.signal }
		);
		if (!trackRes.ok) throw new Error(`trip-replay ${trackRes.status}`);
		const body: { positions?: TrackPoint[]; metadata?: { detail?: string } } =
			await trackRes.json();

		pointRouteStats.set({
			deviceId,
			serverId,
			from,
			to,
			...meta.stats,
			quality: meta.quality,
			detail: body.metadata?.detail ?? ''
		});
		pointRoutePath.set(body.positions ?? []);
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
