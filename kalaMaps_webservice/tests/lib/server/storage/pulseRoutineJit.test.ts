import { describe, it, expect, vi } from 'vitest';

vi.mock('$lib/server/storage/kalamapsDb', () => ({ kmQueryLong: vi.fn() }));

import { kmQueryLong } from '$lib/server/storage/kalamapsDb';
import { queryRoutineTrips } from '$lib/server/storage/pulseRoutine';
import { PULSE_JIT_ABOVE_COST } from '$lib/server/storage/pulse';

describe('queryRoutineTrips', () => {
	it('passes jitAboveCost', async () => {
		vi.mocked(kmQueryLong).mockResolvedValue({ rows: [], rowCount: 0 } as never);
		await queryRoutineTrips('s', 1, new Date('2026-09-01T00:00:00Z'), new Date('2026-09-08T00:00:00Z'));
		expect(vi.mocked(kmQueryLong).mock.calls[0][2]).toEqual({ jitAboveCost: PULSE_JIT_ABOVE_COST });
	});
});
