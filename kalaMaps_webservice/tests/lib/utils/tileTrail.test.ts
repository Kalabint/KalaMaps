import { describe, it, expect } from 'vitest';
import { chainFrom, tilePoints, type BinaryTile, type TilePoint } from '$lib/utils/tileTrail';
import { pulseDotsAt, EMIT_MS, RUN_MS } from '$lib/utils/clickPulse';
import { cumulativeKm } from '$lib/utils/routeGeometry';

/** A binary MVT point table (loaders.gl shape) for one tile. */
function tile(
	index: BinaryTile['index'],
	rows: { dev: number; ts: number; x: number; y: number; server?: string }[]
): BinaryTile {
	return {
		index,
		content: {
			points: {
				positions: { value: new Float64Array(rows.flatMap((r) => [r.x, r.y])), size: 2 },
				featureIds: { value: new Uint32Array(rows.map((_, i) => i)), size: 1 },
				numericProps: {
					deviceid: { value: new Float64Array(rows.map((r) => r.dev)), size: 1 },
					timestamp: { value: new Float64Array(rows.map((r) => r.ts)), size: 1 }
				},
				properties: rows.map((r) => ({ server_id: r.server ?? 's1' }))
			}
		}
	};
}

describe('tilePoints', () => {
	it('reads one device of one server across tiles, in lng/lat, sorted, deduped', () => {
		const a = tile({ x: 0, y: 0, z: 1 }, [
			{ dev: 7, ts: 30, x: 0.5, y: 0.5 },
			{ dev: 8, ts: 10, x: 0.1, y: 0.1 },
			{ dev: 7, ts: 20, x: 0, y: 1 }
		]);
		const b = tile({ x: 1, y: 0, z: 1 }, [
			{ dev: 7, ts: 30, x: 0.5, y: 0.5 },
			{ dev: 7, ts: 40, x: 0, y: 1, server: 's2' }
		]);
		const pts = tilePoints([a, b, { index: { x: 0, y: 1, z: 1 }, content: [] }], 7, 's1');
		expect(pts.map((p) => p.ts)).toEqual([20, 30]);
		// Tile (0,0,z1) spans lng -180..0 and lat 85.05..0; its bottom-left corner is (-180, 0).
		expect(pts[0].at[0]).toBeCloseTo(-180);
		expect(pts[0].at[1]).toBeCloseTo(0);
		expect(pts[1].at[0]).toBeCloseTo(-90);
	});
});

describe('chainFrom', () => {
	const P = (ts: number, lng: number): TilePoint => ({ ts, at: [lng, 47] });
	const pts = [P(0, 1), P(2000, 2), P(2100, 3), P(2200, 4), P(2300, 5), P(9000, 6)];

	it('walks both ways from the nearest point while gaps are within the limit', () => {
		const { back, fwd } = chainFrom(pts, 2190, 900);
		expect(back.map((p) => p[0])).toEqual([4, 3, 2]);
		expect(fwd.map((p) => p[0])).toEqual([4, 5]);
	});

	it('is empty without points', () => {
		expect(chainFrom([], 5, 900)).toEqual({ back: [], fwd: [] });
	});
});

describe('pulseDotsAt', () => {
	const path = (coords: [number, number][]) => ({ coords, cum: cumulativeKm(coords) });
	const line = path([
		[7, 47],
		[7.1, 47]
	]);

	it('emits a dot per path every EMIT_MS, each running out over RUN_MS and fading', () => {
		expect(pulseDotsAt([line], 0)).toEqual([{ position: [7, 47], alpha: 1 }]);
		const mid = pulseDotsAt([line], RUN_MS / 2);
		const first = mid[0];
		expect(first.position[0]).toBeCloseTo(7.05, 3);
		expect(first.alpha).toBeCloseTo(0.5);
		expect(mid).toHaveLength(Math.floor(RUN_MS / 2 / EMIT_MS) + 1);
		// Past RUN_MS the first pulse is gone.
		expect(pulseDotsAt([line], RUN_MS + 1).every((d) => d.alpha < 1)).toBe(true);
		expect(pulseDotsAt([line], RUN_MS + 1).length).toBe(Math.floor(RUN_MS / EMIT_MS));
	});

	it('pulses a single point in place', () => {
		const dots = pulseDotsAt([path([[7, 47]])], RUN_MS / 2);
		expect(dots.every((d) => d.position[0] === 7 && d.position[1] === 47)).toBe(true);
	});
});
