/**
 * A device's points in the map's loaded track tiles, chained by time from one
 * clicked fix: the part of the trip the tiles already hold, read without a request.
 *
 * Reads deck's binary MVT tile content (loaders.gl, `coordinates: 'local'`: x/y
 * in 0..1 across the tile, y down; speed in knots as km_pruned stores it). The
 * tile keeps one point per device per snap cell, the latest pass, so an older
 * trip on a road driven since has holes here.
 */

import type { TrackPoint } from '$lib/utils/follow/trackLod';
import { KNOTS_TO_KMH } from '$lib/shared/units';

export interface BinaryTile {
	index: { x: number; y: number; z: number };
	content: unknown;
}

interface BinaryColumn {
	value: ArrayLike<number>;
	size: number;
}
/** A binary MVT tile's points, column by column. */
export interface BinaryPoints {
	positions: BinaryColumn;
	featureIds: BinaryColumn;
	numericProps: Record<string, BinaryColumn | undefined>;
	properties: Record<string, unknown>[];
}

function lngLat(x: number, y: number, t: BinaryTile['index']): [number, number] {
	const n = 2 ** t.z;
	const lng = ((t.x + x) / n) * 360 - 180;
	const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (t.y + y)) / n))) * 180) / Math.PI;
	return [lng, lat];
}

/** The device's points across `tiles`, ascending by ts, one per ts. */
export function tilePoints(tiles: BinaryTile[], deviceId: number, serverId: string): TrackPoint[] {
	const out: TrackPoint[] = [];
	for (const tile of tiles) {
		const pts = (tile.content as { points?: BinaryPoints } | null)?.points;
		const num = pts?.numericProps;
		const dev = num?.deviceid?.value;
		const ts = num?.timestamp?.value;
		if (!pts || !dev || !ts) continue;
		const speed = num.speed?.value;
		const dir = num.direction?.value;
		const pos = pts.positions.value;
		const size = pts.positions.size;
		const fid = pts.featureIds.value;
		for (let i = 0; i < dev.length; i++) {
			if (dev[i] !== deviceId) continue;
			if (serverId && String(pts.properties[fid[i]]?.server_id ?? '') !== serverId) continue;
			const [lng, lat] = lngLat(pos[i * size], pos[i * size + 1], tile.index);
			out.push({
				ts: ts[i] * 1000,
				lat,
				lng,
				speed: (speed?.[i] ?? 0) * KNOTS_TO_KMH,
				course: dir?.[i] ?? 0,
				alt: 0
			});
		}
	}
	out.sort((a, b) => a.ts - b.ts);
	// A point in two tiles' buffers comes back twice.
	return out.filter((p, i) => i === 0 || p.ts !== out[i - 1].ts);
}

/**
 * From the point nearest `ts` (epoch ms): the run of points whose neighbours are
 * at most `gapMs` apart, and that point's index in it.
 */
export function tileTrip(
	pts: TrackPoint[],
	ts: number,
	gapMs: number
): { track: TrackPoint[]; c: number } {
	if (!pts.length) return { track: [], c: 0 };
	let c = 0;
	for (let i = 1; i < pts.length; i++)
		if (Math.abs(pts[i].ts - ts) < Math.abs(pts[c].ts - ts)) c = i;
	let lo = c;
	let hi = c;
	while (lo > 0 && pts[lo].ts - pts[lo - 1].ts <= gapMs) lo--;
	while (hi < pts.length - 1 && pts[hi + 1].ts - pts[hi].ts <= gapMs) hi++;
	return { track: pts.slice(lo, hi + 1), c: c - lo };
}
