import { describe, expect, it } from 'vitest';
import {
	flowTiles,
	flowTileUrl,
	flowTileZoom,
	groundPolygon,
	inPolygon,
	MAX_TILES,
	worldX,
	worldY
} from '$lib/utils/flow/view';

const Z = 13;
const N = 2 ** Z;
const [TX, TY] = [4280, 2870];
/** A rectangle from (x0, y0) to (x1, y1), in tiles from a made-up tile. */
const rect = (x0: number, y0: number, x1: number, y1: number) =>
	[
		[x0, y0],
		[x1, y0],
		[x1, y1],
		[x0, y1]
	].flatMap(([x, y]) => [(TX + x) / N, (TY + y) / N]);
const at = (x: number, y: number): [number, number] => [(TX + x) / N, (TY + y) / N];
const names = (tiles: { x: number; y: number }[]) => tiles.map((t) => `${t.x - TX},${t.y - TY}`);

describe('flow tiles', () => {
	it('come at zoom 13 for every street zoom, at the map zoom below', () => {
		expect([10.4, 11.9, 12.99, 13, 17].map(flowTileZoom)).toEqual([10, 11, 12, 13, 13]);
	});

	it('have the shape version and the hour in the query', () => {
		expect(flowTileUrl(13, 1, 2, 7)).toBe('/api/h3-flow/13/1/2?v=2&hour=7');
		expect(flowTileUrl(13, 1, 2, null)).toBe('/api/h3-flow/13/1/2?v=2');
	});

	it('are those of the view from its middle outwards, then one ring around', () => {
		const { view, ring } = flowTiles(rect(0.1, 0.1, 2.9, 0.9), at(0.5, 0.5), Z);
		expect(names(view)).toEqual(['0,0', '1,0', '2,0']);
		expect(ring).toHaveLength(12);
		expect(names(ring.slice(0, 3)).sort()).toEqual(['-1,0', '0,-1', '0,1']);
	});

	it('leave out what a tilted view does not touch of its bounding box', () => {
		// Narrow at the near end, wide at the far one.
		const poly = [
			[0, 0],
			[8, 0],
			[4.6, 4],
			[3.4, 4]
		].flatMap(([x, y]) => at(x, y));
		const { view } = flowTiles(poly, at(4, 3.5), Z);
		expect(names(view)).not.toContain('0,3');
		expect(names(view)).toContain('0,0');
		expect(view.length).toBeLessThan(9 * 5);
	});

	it('are no more than the cap, the rim left out', () => {
		const { view } = flowTiles(rect(0, 0, 20, 20), at(10, 10), Z);
		expect(view).toHaveLength(MAX_TILES);
		expect(Math.max(...view.map((t) => Math.abs(t.x + 0.5 - TX - 10)))).toBeLessThan(5);
	});
});

describe('groundPolygon', () => {
	const [lon, lat] = [8, 47];
	/** A flat or a tilted screen: the metres a pixel grow towards the top. */
	function map(metresAt: (y: number) => number) {
		const toWorld = (m: number) => m / (40_075_200 * Math.cos((lat * Math.PI) / 180));
		const unproject = ([x, y]: [number, number]) => ({
			lng: lon + toWorld((x - 500) * metresAt(y)) * 360,
			lat: lat - ((y - 400) * metresAt(y)) / 111_320
		});
		return {
			getCanvas: () => ({ clientWidth: 1000, clientHeight: 800 }),
			unproject,
			project: (p: { lat: number }) => {
				// The rows' own inverse, by bisection: further up is further north.
				let low = 0;
				let high = 800;
				for (let i = 0; i < 40; i++) {
					const mid = (low + high) / 2;
					if (unproject([0, mid]).lat > p.lat) low = mid;
					else high = mid;
				}
				return { x: 500, y: low };
			}
		} as never;
	}

	it('is the screen on the ground, grown by a fifth', () => {
		const poly = groundPolygon(map(() => 2));
		const xs = poly.filter((_, i) => i % 2 === 0);
		const width = (Math.max(...xs) - Math.min(...xs)) * 40_075_200 * Math.cos((lat * Math.PI) / 180);
		expect(width / 2000).toBeCloseTo(1.2, 2);
		expect(inPolygon(poly, worldX(lon), worldY(lat))).toBe(true);
	});

	it('is cut where a pixel of the far edge covers more than 60 m', () => {
		// 20 m a pixel in the middle, 100 m at the top.
		const poly = groundPolygon(map((y) => (y >= 400 ? 20 : 20 + (400 - y) / 5)));
		const north = Math.min(...poly.filter((_, i) => i % 2 === 1));
		// 60 m is at pixel row 200.
		const cut = groundPolygon(map(() => 1));
		expect(cut).toHaveLength(8);
		expect(inPolygon(poly, worldX(lon), worldY(lat + (200 * 60) / 111_320))).toBe(true);
		expect(north).toBeGreaterThan(worldY(lat + (400 * 100) / 111_320));
	});
});
