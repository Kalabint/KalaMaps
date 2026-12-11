import { describe, it, expect, vi } from 'vitest';

vi.mock('$lib/server/storage/kalamapsDb', () => ({ kmQueryLong: vi.fn() }));
import { kmQueryLong } from '$lib/server/storage/kalamapsDb';
import { storageUse, TABLE_SIZES_SQL } from '$lib/server/storage/storageUse';

describe('storageUse', () => {
	it('combines db size, grouped tables and the host disk from one catalog query', async () => {
		vi.mocked(kmQueryLong).mockImplementation((async (sql: string) =>
			sql.includes('pg_database_size')
				? { rows: [{ bytes: 5000 }] }
				: {
						rows: [
							{ name: 'km_positions', total_bytes: 4000, table_bytes: 3000, rows_est: 10 },
							{ name: 'scratch', total_bytes: 100, table_bytes: 100, rows_est: 1 }
						]
					}) as never);
		const r = await storageUse();
		expect(r.dbBytes).toBe(5000);
		expect(r.core.map((t) => t.name)).toEqual(['km_positions']);
		expect(r.other.map((t) => t.name)).toEqual(['scratch']);
		expect(r.disk === null || r.disk.sizeBytes > 0).toBe(true);
		expect(TABLE_SIZES_SQL).not.toMatch(/count\(/i);
	});
});
