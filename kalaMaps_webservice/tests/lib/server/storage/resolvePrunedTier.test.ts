import { describe, it, expect, vi } from 'vitest';

// A fake pg pool that answers with the tier ladder; the schema bootstrap gets the same rows.
vi.mock('pg', () => {
	// As seeded: log2(metres) and the zoom from which the tier is drawn.
	const rows = [15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3].map((log2_m, i) => ({
		log2_m,
		min_zoom: [0, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 18, 19][i],
		distance_m: 2 ** log2_m
	}));
	class Pool {
		on() {}
		query = async () => ({ rows, rowCount: rows.length });
	}
	class Client {
		connect = async () => {};
		query = async () => ({ rows: [], rowCount: 1 });
		end = async () => {};
	}
	return { default: { Pool, Client } };
});

import { resolvePrunedTier } from '$lib/server/storage/kalamapsDb';

describe('resolvePrunedTier', () => {
	// The tile's grid cells lie within those of the zoom before only so (queries/mvt.ts).
	it('keeps the grid sizes of all zooms a whole power of two apart', async () => {
		const sizes: number[] = [];
		for (let z = 0; z <= 22; z++) sizes.push((await resolvePrunedTier(z, 0.1)).tolerance);
		for (let z = 1; z < sizes.length; z++) {
			const halvings = Math.log2(sizes[z - 1] / sizes[z]);
			expect(halvings).toBeGreaterThanOrEqual(0);
			expect(Number.isInteger(halvings)).toBe(true);
		}
	});
});
