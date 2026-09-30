import { describe, it, expect } from 'vitest';
import { tilePoints, tileTrip, type BinaryTile } from '$lib/utils/tileTrail';
import { particleTrip, revealedAt, ringAt, RUN_MS } from '$lib/utils/clickPulse';
import type { TrackPoint } from '$lib/utils/follow/trackLod';

/** A binary MVT point table (loaders.gl shape) for one tile. */
function tile(
	index: BinaryTile['index'],
	rows: { dev: number; ts: number; x: number; y: number; kn?: number; server?: string }[]
): BinaryTile {
	return {
		index,
		content: {
			points: {
				positions: { value: new Float64Array(rows.flatMap((r) => [r.x, r.y])), size: 2 },
				featureIds: { value: new Uint32Array(rows.map((_, i) => i)), size: 1 },
				numericProps: {
					deviceid: { value: new Float64Array(rows.map((r) => r.dev)), size: 1 },
					timestamp: { value: new Float64Array(rows.map((r) => r.ts)), size: 1 },
					speed: { value: new Float64Array(rows.map((r) => r.kn ?? 0)), size: 1 },
					direction: { value: new Float64Array(rows.map(() => 90)), size: 1 }
				},
				properties: rows.map((r) => ({ server_id: r.server ?? 's1' }))
			}
		}
	};
}

const T = (ts: number, lng: number): TrackPoint => ({
	ts,
	lat: 47,
	lng,
	speed: 50,
	course: 0,
	alt: 0
});

describe('tilePoints', () => {
	it('reads one device of one server across tiles as track points, sorted, deduped', () => {
		const a = tile({ x: 0, y: 0, z: 1 }, [
			{ dev: 7, ts: 30, x: 0.5, y: 0.5, kn: 10 },
			{ dev: 8, ts: 10, x: 0.1, y: 0.1 },
			{ dev: 7, ts: 20, x: 0, y: 1 }
		]);
		const b = tile({ x: 1, y: 0, z: 1 }, [
			{ dev: 7, ts: 30, x: 0.5, y: 0.5 },
			{ dev: 7, ts: 40, x: 0, y: 1, server: 's2' }
		]);
		const pts = tilePoints([a, b, { index: { x: 0, y: 1, z: 1 }, content: [] }], 7, 's1');
		expect(pts.map((p) => p.ts)).toEqual([20_000, 30_000]);
		// Tile (0,0,z1) spans lng -180..0 and lat 85.05..0; its bottom-left corner is (-180, 0).
		expect(pts[0].lng).toBeCloseTo(-180);
		expect(pts[0].lat).toBeCloseTo(0);
		expect(pts[1].lng).toBeCloseTo(-90);
		expect(pts[1].speed).toBeCloseTo(18.52);
		expect(pts[1].course).toBe(90);
	});
});

describe('tileTrip', () => {
	const pts = [T(0, 1), T(2000, 2), T(2100, 3), T(2200, 4), T(2300, 5), T(9000, 6)];

	it('keeps the run around the nearest point while gaps are within the limit', () => {
		const { track, c } = tileTrip(pts, 2190, 900);
		expect(track.map((p) => p.lng)).toEqual([2, 3, 4, 5]);
		expect(track[c].lng).toBe(4);
	});

	it('is empty without points', () => {
		expect(tileTrip([], 5, 900)).toEqual({ track: [], c: 0 });
	});
});

describe('particleTrip', () => {
	it('times the vertices ease-out over RUN_MS: fast away from the click, slow at the end', () => {
		const t = particleTrip([
			[7, 47],
			[7.05, 47],
			[7.1, 47]
		]).timestamps;
		expect(t[0]).toBe(0);
		expect(t[2]).toBeCloseTo(RUN_MS);
		// Half the distance is reached after 1 - sqrt(0.5) = 29% of the run.
		expect(t[1] / RUN_MS).toBeCloseTo(1 - Math.SQRT1_2, 3);
	});
});

describe('revealedAt', () => {
	// Click at index 2; forward reaches index 3 at 100 ms, 4 at 200 ms; back reaches 1 at 100, 0 at 200.
	const track = [T(0, 0), T(1, 1), T(2, 2), T(3, 3), T(4, 4)];
	const times = [0, 100, 200];

	it('grows both ways from the click, ends at the particle heads', () => {
		expect(revealedAt(track, 2, times, times, 0).map((p) => p.lng)).toEqual([2, 2, 2]);
		expect(revealedAt(track, 2, times, times, 150).map((p) => p.lng)).toEqual([0.5, 1, 2, 3, 3.5]);
		expect(revealedAt(track, 2, times, times, 200).map((p) => p.lng)).toEqual([0, 1, 2, 3, 4]);
	});

	it('handles a click at the end of the run', () => {
		expect(revealedAt(track, 4, times, [0], 150).map((p) => p.lng)).toEqual([2.5, 3, 4]);
	});
});

describe('ringAt', () => {
	it('grows and fades over the run, then stays gone', () => {
		expect(ringAt(0)).toEqual({ px: 4, alpha: 1 });
		const mid = ringAt(RUN_MS / 2);
		expect(mid.px).toBeGreaterThan(4);
		expect(mid.alpha).toBeCloseTo(0.5);
		expect(ringAt(RUN_MS + 100).alpha).toBe(0);
	});
});
