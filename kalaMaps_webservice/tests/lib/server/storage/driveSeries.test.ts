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
		for (const [key, ...names] of [
			['rpm', 'io36', 'rpm'],
			['coolant', 'io32', 'coolantTemp', 'coolant'],
			['throttle', 'io41', 'throttle'],
			['load', 'io31', 'engineLoad', 'load']
		]) {
			expect(sql).toContain(column(`COALESCE(${names.map((n) => `a."${n}"`).join(', ')})`, key));
		}
		// the text is parsed once a row, and a row without any keeps its place
		expect(sql).toContain('LEFT JOIN LATERAL json_to_record(attributes::json) AS a(');
		expect(sql).not.toContain('->>');
		// one name each for the rest
		expect(sql).toContain(column(`a."io60"`, 'fuelRate'));
		expect(sql).toContain(column(`a."power"`, 'volts'));
		expect(sql).toContain(column(`a."ignition"`, 'ignition'));
		expect(sql).toContain(column(`a."temp1"`, 'temperature'));
	});

	it('keeps the columns that have a value, and no height that is 0 throughout', async () => {
		const rows = [
			{ t: 1, kmh: 5, height: 0, heartRate: null, others: { sat: 7 } },
			{ t: 2, kmh: 6, height: 0, heartRate: 120, others: null }
		];
		const { got } = await series([], rows, true);
		expect(got).toEqual({
			t: [1, 2],
			kmh: [5, 6],
			heartRate: [null, 120],
			others: ['sat'],
			more: { sat: [7, null] }
		});
	});

	it('gives null for a height of 0 in the middle of a drive far from the sea', async () => {
		const rows = [400, 0, 405].map((height, t) => ({ t, kmh: 5, height }));
		const { got } = await series([], rows, true);
		expect(got.height).toEqual([400, null, 405]);
	});

	async function series(notes: object[], rows: object[], more = false) {
		const asked: string[] = [];
		vi.mocked(kmQueryLong).mockImplementation((async (sql: string) => {
			asked.push(sql);
			if (sql.includes('jsonb_each')) return { rows: notes };
			return { rows: sql.includes('SELECT DISTINCT e.key') ? [] : rows };
		}) as never);
		const got = await queryDriveSeries('s', 1, new Date(0), new Date(10_000), more);
		return { got, asked };
	}

	it('reads the raw positions, and a kept row only where its raw row is gone', async () => {
		const { asked } = await series([], []);
		expect(asked[0]).toContain('FROM km_positions');
		expect(asked[0]).toContain('is_spike IS NOT TRUE');
		expect(asked[0]).toContain('r.id = p.id');
		expect(asked[0]).toContain('DISTINCT ON (fixtime)');
	});

	it('answers the alarms of the fixes and of the notes, and no key without one', async () => {
		vi.mocked(kmQueryLong).mockImplementation((async (sql: string) => {
			if (sql.includes('jsonb_array_elements')) return { rows: [{ t: 3000, alarm: 'sos' }] };
			if (sql.includes('ST_Y(geom)')) {
				// a raw row has no geom of its own
				expect(sql).toContain('attributes, lat, lon');
				return { rows: [{ t: 1000, alarm: 'hardBraking', kmh: 5, lat: 1, lon: 2 }] };
			}
			return { rows: [] };
		}) as never);
		const got = await queryDriveSeries('s', 1, new Date(0), new Date(10_000));
		expect(got.alarms).toEqual([
			{ t: 1000, alarm: 'hardBraking', kmh: 5, lat: 1, lon: 2 },
			{ t: 3000, alarm: 'sos', kmh: null, lat: null, lon: null, noted: true }
		]);
		expect((await series([], [{ t: 1, kmh: 5 }])).got).not.toHaveProperty('alarms');
	});

	it('fails while the column is missing, and asks again at the next request', async () => {
		vi.mocked(kmQueryLong).mockImplementation((async (sql: string) => {
			if (sql.includes('jsonb_each')) throw new Error('column "att_compressed" does not exist');
			return { rows: [] };
		}) as never);
		const read = () => queryDriveSeries('s', 1, new Date(0), new Date(10_000));
		await expect(read()).rejects.toThrow('att_compressed');
		const { got } = await series([], [{ t: 1, kmh: 5 }]);
		expect(got).toEqual({ t: [1], kmh: [5], others: [] });
	});

	it('adds each noted value as a point of its own, the other channels null', async () => {
		const notes = [
			{ t: 2000, key: 'io36', v: 4000 },
			{ t: 2000, key: 'rpm', v: 1 },
			{ t: 2000, key: 'power', v: 9.1 },
			{ t: 3000, key: 'speed', v: 55 },
			{ t: 3000, key: 'sat', v: 2 },
			{ t: 5000, key: 'power', v: 9.9 }
		];
		const rows = [
			{ t: 1000, kmh: 5, rpm: 800, volts: 12.6, others: null },
			{ t: 5000, kmh: 6, rpm: 900, volts: 12.5, others: null }
		];
		const { got } = await series(notes, rows, true);
		expect(got).toEqual({
			t: [1000, 2000, 3000, 5000],
			kmh: [5, null, 55, 6],
			// the IO number wins over the name; a row's own value over a note at its time
			rpm: [800, 4000, null, 900],
			volts: [12.6, 9.1, null, 12.5],
			note: [null, 1, 1, null],
			others: ['sat'],
			more: { sat: [null, null, 2, null] }
		});
	});
});
