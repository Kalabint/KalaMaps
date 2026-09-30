import type { Rect } from '$lib/utils/follow/trackLod';

/**
 * `/api/trip-replay/<id>[<sub>]?<params>[&server=]`: one builder for the track
 * endpoint and its /extent sibling, so the optional ?server= cannot end up on the
 * wrong side of a subpath.
 */
export function tripReplayUrl(
	deviceId: number,
	serverId: string,
	sub: '' | '/extent',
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
