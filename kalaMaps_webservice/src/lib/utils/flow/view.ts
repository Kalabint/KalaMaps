/**
 * Where the flow is on the map: Web Mercator world units (0..1 both ways, y southwards), the
 * ground the screen shows as a polygon, and the flow tiles that polygon touches.
 */
import type * as maplibregl from 'maplibre-gl';

/** Below this map zoom there is no flow: a view holds more cells than it could show. */
export const FLOW_MIN_ZOOM = 10;
/** From this map zoom the res-12 cells are read, below it res 10. */
export const FLOW_FINE_ZOOM = 12;
/** Most tiles of one view. */
export const MAX_TILES = 48;
/** The far edge of a tilted view is cut where a pixel across it covers more metres than this. */
const MAX_M_PX = 60;
/** The polygon is this much larger than the screen's ground, so a small pan finds particles. */
const GROW = 1.2;
/** Metres round the world: 360 degrees of 111.32 km. */
const EARTH_M = 111_320 * 360;
/**
 * Part of every flow tile URL. Raise it whenever the shape of a mode changes: browsers keep
 * the tiles for an hour, and cells of another shape walk as no traffic at all.
 */
const TILE_VERSION = 3;

export const worldX = (lon: number) => (lon + 180) / 360;
export const worldY = (lat: number) =>
	0.5 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / (2 * Math.PI);
/** Metres of ground to a world unit at this y; the same both ways. */
export const metresPerWorld = (y: number) => EARTH_M / Math.cosh(Math.PI * (1 - 2 * y));

/** The flow tiles' zoom for a map zoom. */
export function flowTileZoom(zoom: number): number {
	return Math.min(13, Math.floor(zoom));
}

export function flowTileUrl(z: number, x: number, y: number, hour: number | null): string {
	return `/api/h3-flow/${z}/${x}/${y}?v=${TILE_VERSION}${hour === null ? '' : `&hour=${hour}`}`;
}

/** Corners as x0, y0, x1, y1, ...; convex. */
export type Polygon = number[];

export function inPolygon(poly: Polygon, x: number, y: number): boolean {
	let inside = false;
	for (let i = 0, j = poly.length - 2; i < poly.length; j = i, i += 2)
		if (
			poly[i + 1] > y !== poly[j + 1] > y &&
			x < ((poly[j] - poly[i]) * (y - poly[i + 1])) / (poly[j + 1] - poly[i + 1]) + poly[i]
		)
			inside = !inside;
	return inside;
}

export type GroundMap = Pick<maplibregl.Map, 'unproject' | 'project' | 'getCanvas'>;

/** The ground the screen shows, grown by a fifth. */
export function groundPolygon(map: GroundMap): Polygon {
	const { clientWidth: w, clientHeight: h } = map.getCanvas();
	const world = (x: number, y: number) => {
		const at = map.unproject([x, y]);
		return [worldX(at.lng), worldY(at.lat)];
	};
	/** Metres a pixel across the screen at this height of it. */
	const across = (y: number) => {
		const [ax, ay] = world(w / 2 - 5, y);
		const [bx, by] = world(w / 2 + 5, y);
		return (Math.hypot(bx - ax, by - ay) * metresPerWorld(ay)) / 10;
	};
	// A view from far out is coarse everywhere: only what is much coarser than its middle is cut.
	const limit = Math.max(MAX_M_PX, 2 * across(h / 2));
	// Above the horizon a point does not come back to where it was asked.
	const good = (y: number) =>
		Math.abs(map.project(map.unproject([w / 2, y])).y - y) < 1 && across(y) <= limit;
	let top = 0;
	if (!good(0)) {
		let bad = 0;
		top = h / 2;
		for (let i = 0; i < 12; i++) {
			const mid = (bad + top) / 2;
			if (good(mid)) top = mid;
			else bad = mid;
		}
	}
	const corners = [world(0, top), world(w, top), world(w, h), world(0, h)];
	const cx = corners.reduce((sum, c) => sum + c[0], 0) / 4;
	const cy = corners.reduce((sum, c) => sum + c[1], 0) / 4;
	return corners.flatMap(([x, y]) => [cx + (x - cx) * GROW, cy + (y - cy) * GROW]);
}

export interface TileAt {
	x: number;
	y: number;
}

/** Whether the square from (x, y), of this size, and the convex polygon overlap. */
function touches(poly: Polygon, x: number, y: number, size: number): boolean {
	// The square's own two axes are the caller's bounding box; here the polygon's edges.
	for (let i = 0, j = poly.length - 2; i < poly.length; j = i, i += 2) {
		const nx = poly[i + 1] - poly[j + 1];
		const ny = poly[j] - poly[i];
		let low = Infinity;
		let high = -Infinity;
		for (let k = 0; k < poly.length; k += 2) {
			const d = nx * poly[k] + ny * poly[k + 1];
			low = Math.min(low, d);
			high = Math.max(high, d);
		}
		const at = nx * x + ny * y;
		const min = at + Math.min(0, nx * size) + Math.min(0, ny * size);
		const max = at + Math.max(0, nx * size) + Math.max(0, ny * size);
		if (max < low || min > high) return false;
	}
	return true;
}

/**
 * The tiles of zoom z: `view`, those the polygon touches, and `ring`, those around them; both
 * from `mid` outwards. What is beyond the cap is the view's rim.
 */
export function flowTiles(
	poly: Polygon,
	mid: [number, number],
	z: number
): { view: TileAt[]; ring: TileAt[] } {
	const n = 2 ** z;
	const clamp = (i: number) => Math.min(n - 1, Math.max(0, i));
	const xs = poly.filter((_, i) => i % 2 === 0);
	const ys = poly.filter((_, i) => i % 2 === 1);
	const off = (t: TileAt) => (t.x + 0.5 - mid[0] * n) ** 2 + (t.y + 0.5 - mid[1] * n) ** 2;
	const view: TileAt[] = [];
	for (
		let x = clamp(Math.floor(Math.min(...xs) * n));
		x <= clamp(Math.floor(Math.max(...xs) * n));
		x++
	)
		for (
			let y = clamp(Math.floor(Math.min(...ys) * n));
			y <= clamp(Math.floor(Math.max(...ys) * n));
			y++
		)
			if (touches(poly, x / n, y / n, 1 / n)) view.push({ x, y });
	view.sort((a, b) => off(a) - off(b));
	view.length = Math.min(view.length, MAX_TILES);
	const seen = new Set(view.map((t) => t.x * n + t.y));
	const ring: TileAt[] = [];
	for (const t of view)
		for (let x = t.x - 1; x <= t.x + 1; x++)
			for (let y = t.y - 1; y <= t.y + 1; y++) {
				if (x < 0 || y < 0 || x >= n || y >= n || seen.has(x * n + y)) continue;
				seen.add(x * n + y);
				ring.push({ x, y });
			}
	ring.sort((a, b) => off(a) - off(b));
	return { view, ring };
}
