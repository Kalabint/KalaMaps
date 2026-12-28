import { describe, it, expect, vi } from 'vitest';

vi.mock('$lib/server/storage/kalamapsDb', () => ({ kmQueryLong: vi.fn() }));

import { kmQueryLong } from '$lib/server/storage/kalamapsDb';
import { queryDriveSeries } from '$lib/server/storage/drives';

describe('queryDriveSeries', () => {
	it('reads each engine channel by its IO number first, then by its Traccar name', async () => {
		vi.mocked(kmQueryLong).mockResolvedValue({ rows: [], rowCount: 0 } as never);
		await queryDriveSeries('s', 1, new Date('2026-09-01T00:00:00Z'), new Date('2026-09-01T01:00:00Z'));
		const sql = vi.mocked(kmQueryLong).mock.calls[0][0];
		const column = (read: string, key: string) =>
			`CASE ${read} WHEN 'true' THEN 1 WHEN 'false' THEN 0 ELSE (${read})::float8 END::float8 AS "${key}"`;
		for (const [key, io, name] of [
			['rpm', 'io36', 'rpm'],
			['coolant', 'io32', 'coolantTemp'],
			['throttle', 'io41', 'throttle'],
			['load', 'io31', 'engineLoad']
		]) {
			expect(sql).toContain(column(`COALESCE(a."${io}", a."${name}")`, key));
		}
		// the text is parsed once a row, and a row without any keeps its place
		expect(sql).toContain('LEFT JOIN LATERAL json_to_record(attributes::json) AS a(');
		expect(sql).not.toContain('->>');
		// one name each for the rest
		expect(sql).toContain(column(`a."io60"`, 'fuelRate'));
		expect(sql).toContain(column(`a."power"`, 'volts'));
		expect(sql).toContain(column(`a."ignition"`, 'ignition'));
	});
});
