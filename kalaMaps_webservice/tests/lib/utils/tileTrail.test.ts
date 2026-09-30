import { describe, it, expect } from 'vitest';
import { tilePoints, tileTrip, type BinaryTile } from '$lib/utils/tileTrail';
import { particleTrip, pulsePaths, ringAt, RUN_MS } from '$lib/utils/clickPulse';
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

describe('pulsePaths', () => {
	const track = [T(0, 7), T(1, 7.01), T(2, 7.02), T(3, 7.03), T(4, 7.04)].map((p, i) => ({
		...p,
		speed: 10 * i
	}));

	it('runs the particles both ways from the click and orients each segment outward', () => {
		const { trips, core } = pulsePaths(track, 2);
		expect(trips.map((t) => t.path.map((q) => q[0]))).toEqual([
			[7.02, 7.01, 7],
			[7.02, 7.03, 7.04]
		]);
		expect(core.map((s) => s.path.map((q) => q[0]))).toEqual([
			[7.01, 7],
			[7.02, 7.01],
			[7.02, 7.03],
			[7.03, 7.04]
		]);
		// Each segment's near end is reached first; the ends match the particle times.
		for (const s of core) expect(s.timestamps[0]).toBeLessThan(s.timestamps[1]);
		expect(core[1].timestamps[0]).toBe(0);
		expect(core[3].timestamps[1]).toBeCloseTo(RUN_MS);
		expect(core.map((s) => s.speed)).toEqual([0, 10, 20, 30]);
	});

	it('has one particle when the click is at an end of the track', () => {
		const { trips, core } = pulsePaths(track, 0);
		expect(trips).toHaveLength(1);
		expect(core).toHaveLength(4);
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
