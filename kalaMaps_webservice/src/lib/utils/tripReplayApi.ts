import type { LodResult, Rect } from '$lib/utils/follow/trackLod';

/**
 * `/api/trip-replay/<id>[<sub>]?<params>[&server=]`: one builder for the track
 * endpoint and its /extent and /quality siblings, so the optional ?server= cannot end up on the
 * wrong side of a subpath.
 */
export function tripReplayUrl(
	deviceId: number,
	serverId: string,
	sub: '' | '/extent' | '/quality',
	params: Record<string, string>
): string {
	const qs = new URLSearchParams(params);
	if (serverId) qs.set('server', serverId);
	return `/api/trip-replay/${deviceId}${sub}?${qs}`;
}

/** Track window params; a `bbox` makes it a viewport patch. */
export function trackParams(
	from: Date,
	to: Date,
	zoom: number,
	bbox?: Rect
): Record<string, string> {
	const p: Record<string, string> = {
		from: from.toISOString(),
		to: to.toISOString(),
		zoom: String(zoom)
	};
	if (bbox) p.bbox = `${bbox.west},${bbox.south},${bbox.east},${bbox.north}`;
	return p;
}

/**
 * The zoom a drive's whole window is fetched at as the skeleton of its LOD track
 * (32 m detail; the endpoint caps a window's rows and steps coarser past that).
 */
export const FIT_ZOOM = 14;

/**
 * One track window of a device from the endpoint; a `bbox` makes it a viewport
 * patch. distanceKm is the window's odometer distance, which the endpoint sends
 * only for a coarse full window.
 */
export async function fetchTrackWindow(
	deviceId: number,
	serverId: string,
	from: Date,
	to: Date,
	zoom: number,
	opts: { signal?: AbortSignal; bbox?: Rect; cache?: RequestCache } = {}
): Promise<LodResult & { distanceKm: number | null }> {
	const res = await fetch(
		tripReplayUrl(deviceId, serverId, '', trackParams(from, to, zoom, opts.bbox)),
		{ credentials: 'include', signal: opts.signal, cache: opts.cache }
	);
	if (!res.ok) throw new Error(await res.text());
	const body = await res.json();
	const km = body.metadata?.distanceKm;
	return {
		positions: body.positions ?? [],
		detail: body.metadata?.detail ?? '',
		distanceKm: typeof km === 'number' ? km : null
	};
}

/**
 * "Finest tier, whatever the ladder is": resolvePrunedTier picks the finest tier
 * whose min_zoom <= zoom, so this tracks a re-tiering without an edit here.
 */
const DRIVE_ZOOM = 24;

/**
 * One drive's track, [from, to] epoch ms, at the finest tier. Padded by a second
 * so the boundary fixes fall inside the window.
 */
export const fetchDriveTrack = (
	deviceId: number,
	serverId: string,
	from: number,
	to: number,
	signal?: AbortSignal
) =>
	fetchTrackWindow(deviceId, serverId, new Date(from - 1000), new Date(to + 1000), DRIVE_ZOOM, {
		signal,
		cache: 'no-store'
	});
