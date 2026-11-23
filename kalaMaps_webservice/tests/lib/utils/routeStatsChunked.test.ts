import { describe, it, expect } from 'vitest';
import {
	chunkBounds,
	chunkCount,
	fetchRouteStatsChunked,
	mergeChunks
} from '$lib/utils/routeStatsChunked';

const cum = Array.from({ length: 101 }, (_, i) => i * 0.5); // 50 km, 0.5 km steps

describe('chunkBounds', () => {
	it('splits into stretches that share their boundary vertex', () => {
		const b = chunkBounds(cum, 4);
		expect(b).toHaveLength(4);
		expect(b[0][0]).toBe(0);
		expect(b[b.length - 1][1]).toBe(100);
		for (let k = 1; k < b.length; k++) expect(b[k][0]).toBe(b[k - 1][1]);
		for (const [i0, i1] of b) expect(cum[i1] - cum[i0]).toBeCloseTo(12.5, 6);
	});

	it('keeps a short line whole', () => {
		expect(chunkBounds([0, 1], 5)).toEqual([[0, 1]]);
		expect(chunkBounds(cum, 1)).toEqual([[0, 100]]);
	});
});

describe('chunkCount', () => {
	it('fills the 3 parallel slots, then one per ~1800 cells, capped at 12', () => {
		expect(chunkCount(3)).toBe(3);
		expect(chunkCount(297)).toBe(10);
		expect(chunkCount(500)).toBe(12);
	});
});

describe('mergeChunks', () => {
	it('shifts km to the whole route and keeps pos unique', () => {
		const a = { cells_total: 2, cells_matched: 1, positions: [{ pos: 0, cum_km: 0 }, { pos: 1, cum_km: 1 }] };
		const b = { cells_total: 3, cells_matched: 3, positions: [{ pos: 0, cum_km: 0.5 }] };
		const m = mergeChunks([a, b], [0, 10])!;
		expect(m.cells_total).toBe(5);
		expect(m.cells_matched).toBe(4);
		expect(m.positions.map((p) => p.cum_km)).toEqual([0, 1, 10.5]);
		expect(new Set(m.positions.map((p) => p.pos)).size).toBe(3);
	});
});

describe('fetchRouteStatsChunked', () => {
	it('posts each stretch and reports progress up to the chunk count', async () => {
		const coords = cum.map((_, i) => [7 + i * 0.001, 47] as [number, number]);
		const bodies: { coords: unknown[]; mode: string }[] = [];
		const fakeFetch = (async (_u: string, init?: RequestInit) => {
			const body = JSON.parse(String(init?.body));
			bodies.push(body);
			return {
				ok: true,
				json: async () => ({ cells_total: 1, cells_matched: 1, positions: [{ pos: 0, cum_km: 0 }] })
			};
		}) as unknown as typeof fetch;
		const seen: number[] = [];
		const r = await fetchRouteStatsChunked(coords, cum, { mode: 'speed' }, {
			fetchImpl: fakeFetch,
			onProgress: (d) => seen.push(d)
		});
		expect(bodies).toHaveLength(3);
		expect(bodies.every((b) => b.mode === 'speed')).toBe(true);
		expect(seen[0]).toBe(0);
		expect(seen[seen.length - 1]).toBe(3);
		expect(r.positions).toHaveLength(3);
	});

	const coords = cum.map((_, i) => [7 + i * 0.001, 47] as [number, number]);
	const whole = { cells_total: 1, cells_matched: 1, positions: [{ pos: 0, cum_km: 0 }] };
	/** A 200 whose body fails to parse for the first `broken` requests. */
	const cutOff = (broken: number) => {
		let calls = 0;
		const f = (async () => ({
			ok: true,
			json: async () => {
				if (calls++ < broken) throw new TypeError('network error');
				return whole;
			}
		})) as unknown as typeof fetch;
		return { f, calls: () => calls };
	};

	it('asks again for a chunk whose body was cut off', async () => {
		const { f, calls } = cutOff(1);
		const r = await fetchRouteStatsChunked(coords, cum, {}, { fetchImpl: f });
		expect(calls()).toBe(4);
		expect(r.positions).toHaveLength(3);
	});

	it('fails with a plain message when the body stays cut off', async () => {
		const { f } = cutOff(Infinity);
		await expect(fetchRouteStatsChunked(coords, cum, {}, { fetchImpl: f })).rejects.toThrow(
			'Statistics response incomplete'
		);
	});
});
