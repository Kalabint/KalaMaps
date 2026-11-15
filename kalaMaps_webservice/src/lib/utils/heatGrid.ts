/**
 * What the Heatmap overlay (heatLayer.ts) and /api/heat share: the server-side tuning and the
 * global Web Mercator pixel grid the heat tiles sit on.
 */

/** The filter and jitter settings /api/heat applies; everything after the raster is client-side. */
export interface HeatSettings {
	/**
	 * A step longer than stepX spacings is drawn only at the track's own cadence:
	 * its time gap (s) at most this, or 3 x the shorter of the steps beside it.
	 * Otherwise it is a gap (a tunnel, tracking off) and stays open.
	 */
	maxGapS: number;
	/** A step implying more than this (km/h) ends the activity. */
	maxKmh: number;
	/**
	 * A step up to this many spacings (about 4 px) is drawn whatever its time gap,
	 * so further out larger gaps close; a longer one only at the track's cadence
	 * (maxGapS), or across a silence the motion carries straight over up to 4 times
	 * this. The spacing is the served tier's, floored at 69 m (one raw ~1 Hz
	 * second at 250 km/h): at the 8 m tier a 33 m motorway step is a real
	 * fix-to-fix step. The floor is fixed, not maxKmh's: tied to it, 130 km/h cut
	 * 200 m ferry steps.
	 */
	stepX: number;
	/** Time-averaged velocity (m/s) below which the track counts as stopped. */
	stopMs: number;
	/** Window (s) the stop velocity is averaged over. */
	stopWinS: number;
	/** Distance (m) from the stop point the track must reach to resume. */
	stopR: number;
	/** Offset sigma in metres (default: 2, against road-snapped GPS; ours is not snapped). */
	jitterM: number;
}

export const HEAT_DEFAULTS: HeatSettings = {
	maxGapS: 30,
	maxKmh: 250,
	stepX: 4,
	stopMs: 0.5,
	stopWinS: 60,
	stopR: 30,
	jitterM: 0
};

/**
 * Block edge in raster pixels: the heat map tile, the block /api/heat draws and
 * the world's side at zoom 0.
 */
export const BLOCK_PX = 512;
/** Finest raster zoom (512 px tiles): 0.1 m per pixel at lat 47. */
export const Z_MAX = 19;
export const EARTH_M = 40_075_016.686;

/** A window onto the world pixel grid at zoom zr; x0/y0/w/h are whole pixels. */
export interface HeatGrid {
	zr: number;
	x0: number;
	y0: number;
	w: number;
	h: number;
}

/** Web Mercator on the unit square, x east, y south. */
export function merc(lng: number, lat: number): [number, number] {
	const sn = Math.sin((lat * Math.PI) / 180);
	return [(lng + 180) / 360, 0.5 - Math.log((1 + sn) / (1 - sn)) / (4 * Math.PI)];
}

export function unmerc(x: number, y: number): [number, number] {
	return [x * 360 - 180, (180 / Math.PI) * Math.atan(Math.sinh(Math.PI * (1 - 2 * y)))];
}

export function worldPx(zr: number): number {
	return BLOCK_PX * 2 ** zr;
}

/** The smallest whole-pixel grid window at zr covering the given lng/lat corners. */
export function gridFromCorners(corners: [number, number][], zr: number): HeatGrid {
	const world = worldPx(zr);
	const xs = corners.map(([lng, lat]) => merc(lng, lat)[0] * world);
	const ys = corners.map(([lng, lat]) => merc(lng, lat)[1] * world);
	const x0 = Math.floor(Math.min(...xs));
	const y0 = Math.floor(Math.min(...ys));
	return {
		zr,
		x0,
		y0,
		w: Math.max(1, Math.ceil(Math.max(...xs)) - x0),
		h: Math.max(1, Math.ceil(Math.max(...ys)) - y0)
	};
}

/** Image-source corners: top-left, top-right, bottom-right, bottom-left. */
export function gridCorners(
	g: HeatGrid
): [[number, number], [number, number], [number, number], [number, number]] {
	const world = worldPx(g.zr);
	const at = (x: number, y: number) => unmerc(x / world, y / world);
	return [at(g.x0, g.y0), at(g.x0 + g.w, g.y0), at(g.x0 + g.w, g.y0 + g.h), at(g.x0, g.y0 + g.h)];
}

/** Metres per raster pixel at the grid's centre. */
export function gridMpp(g: HeatGrid): number {
	const world = worldPx(g.zr);
	const lat = unmerc(0, (g.y0 + g.h / 2) / world)[1];
	return (EARTH_M * Math.cos((lat * Math.PI) / 180)) / world;
}
