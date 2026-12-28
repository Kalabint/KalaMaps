import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('$lib/server/storage/kalamapsDb', () => ({ kmQueryLong: vi.fn() }));

import { kmQueryLong } from '$lib/server/storage/kalamapsDb';
import { queryRoutineTrips } from '$lib/server/storage/pulseRoutine';

const query = vi.mocked(kmQueryLong);
const from = new Date('2026-09-01T00:00:00Z');
const to = new Date('2026-11-03T00:00:00Z');

describe('queryRoutineTrips', () => {
	beforeEach(() => {
		query.mockReset();
		query.mockResolvedValue({ rows: [] } as never);
	});

	it('reads once for those who ask at the same time', async () => {
		await Promise.all([
			queryRoutineTrips('s', 1, from, to),
			queryRoutineTrips('s', 1, from, to)
		]);
		expect(query).toHaveBeenCalledTimes(1);
	});

	it('reads again for another device, and once the read is over', async () => {
		await Promise.all([queryRoutineTrips('s', 1, from, to), queryRoutineTrips('s', 2, from, to)]);
		await queryRoutineTrips('s', 1, from, to);
		expect(query).toHaveBeenCalledTimes(3);
	});

	it('does not hand a failed read to the next one', async () => {
		query.mockRejectedValueOnce(new Error('timeout'));
		await expect(queryRoutineTrips('s', 1, from, to)).rejects.toThrow('timeout');
		await expect(queryRoutineTrips('s', 1, from, to)).resolves.toEqual([]);
	});
});
