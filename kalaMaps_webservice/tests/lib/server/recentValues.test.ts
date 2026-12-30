import { beforeEach, describe, expect, it, vi } from 'vitest';

const kmQuery = vi.hoisted(() => vi.fn());
vi.mock('$lib/server/storage/kalamapsDb', () => ({ kmQuery }));

import { queryRecentValues } from '$lib/server/storage/lastFix';

const fix = { ts: 9000, lat: 46, lon: 7, speed_kmh: 18.52, course: null, altitude: 500, accuracy: 3 };
let buffer: object[];
let archive: object[];

beforeEach(() => {
	buffer = [];
	archive = [];
	kmQuery.mockReset().mockImplementation(async (sql: string) => {
		if (sql.includes('json_each'))
			return { rows: sql.includes('km_pruned') ? archive : buffer };
		return { rows: sql.includes('km_positions') && buffer.length ? [fix] : [] };
	});
});

describe('queryRecentValues', () => {
	it('unites the attributes of late with the newest fix, a missing field left out', async () => {
		buffer = [
			{ key: 'door', value: false, at: 1000 },
			{ key: 'io9', value: 4, at: 9000 }
		];
		const out = await queryRecentValues('a', 1);
		expect(out.door).toEqual({ value: false, at: 1000 });
		expect(out.io9).toEqual({ value: 4, at: 9000 });
		expect(out.speed.value).toBeCloseTo(10);
		expect(out.altitude).toEqual({ value: 500, at: 9000 });
		expect(out).not.toHaveProperty('course');
		expect(kmQuery.mock.calls.every(([, p]) => p[0] === 'a' && p[1] === 1)).toBe(true);
	});

	it('reads the archive once the buffer has none', async () => {
		archive = [{ key: 'io9', value: 4, at: 50 }];
		expect(await queryRecentValues('a', 1)).toEqual({ io9: { value: 4, at: 50 } });
	});
});
