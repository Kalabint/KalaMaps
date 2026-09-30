/**
 * A device's points in the map's loaded track tiles, chained by time from one
 * clicked fix: the part of the trip the tiles already hold, read without a request.
 *
 * Reads deck's binary MVT tile content (loaders.gl, `coordinates: 'local'`: x/y
 * in 0..1 across the tile, y down). The tile keeps one point per device per snap
 * cell, the latest pass, so an older trip on a road driven since has holes here.
 */

export interface BinaryTile {
	index: { x: number; y: number; z: number };
	content: unknown;
}

export type TilePoint = { ts: number; at: [number, number] };

interface BinaryColumn {
	value: ArrayLike<number>;
	size: number;
}
interface BinaryPoints {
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

/** The device's points across `tiles`, ascending by ts (epoch s), one per ts. */
export function tilePoints(tiles: BinaryTile[], deviceId: number, serverId: string): TilePoint[] {
	const out: TilePoint[] = [];
	for (const tile of tiles) {
		const pts = (tile.content as { points?: BinaryPoints } | null)?.points;
		const dev = pts?.numericProps.deviceid?.value;
		const ts = pts?.numericProps.timestamp?.value;
		if (!pts || !dev || !ts) continue;
		const pos = pts.positions.value;
		const size = pts.positions.size;
		const fid = pts.featureIds.value;
		for (let i = 0; i < dev.length; i++) {
			if (dev[i] !== deviceId) continue;
			if (serverId && String(pts.properties[fid[i]]?.server_id ?? '') !== serverId) continue;
			out.push({ ts: ts[i], at: lngLat(pos[i * size], pos[i * size + 1], tile.index) });
		}
	}
	out.sort((a, b) => a.ts - b.ts);
	// A point in two tiles' buffers comes back twice.
	return out.filter((p, i) => i === 0 || p.ts !== out[i - 1].ts);
}

/**
 * From the point nearest `ts`: the points back and forward in time while
 * neighbours are at most `gapS` apart. Both lists start at that point.
 */
export function chainFrom(
	pts: TilePoint[],
	ts: number,
	gapS: number
): { back: [number, number][]; fwd: [number, number][] } {
	if (!pts.length) return { back: [], fwd: [] };
	let c = 0;
	for (let i = 1; i < pts.length; i++)
		if (Math.abs(pts[i].ts - ts) < Math.abs(pts[c].ts - ts)) c = i;
	let lo = c;
	let hi = c;
	while (lo > 0 && pts[lo].ts - pts[lo - 1].ts <= gapS) lo--;
	while (hi < pts.length - 1 && pts[hi + 1].ts - pts[hi].ts <= gapS) hi++;
	return {
		back: pts
			.slice(lo, c + 1)
			.reverse()
			.map((p) => p.at),
		fwd: pts.slice(c, hi + 1).map((p) => p.at)
	};
}
