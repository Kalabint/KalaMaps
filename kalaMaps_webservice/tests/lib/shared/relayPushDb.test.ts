import { describe, it, expect, vi } from 'vitest';

const query = vi.fn();
vi.mock('pg', () => ({
	default: {
		Pool: class {
			query = query;
			on() {}
		}
	}
}));

import { latestStoredPositions } from '../../../src/lib/shared/relayDb';

describe('latestStoredPositions', () => {
	it('reads every device, one lateral probe per table, without spikes and (0,0)', async () => {
		query.mockResolvedValue({ rows: [] });
		await latestStoredPositions();
		const sql = String(query.mock.calls[0][0]).replace(/\s+/g, ' ');
		expect(sql).toContain("d.source <> 'traccar'");
		expect(sql).toContain('NOT d.disabled');
		expect(sql).toContain('NOT EXISTS (SELECT 1 FROM km_connections');
		expect(sql).toContain('ORDER BY q.fixtime DESC LIMIT 1');
		expect(sql).toContain('is_spike IS NOT TRUE');
		expect(sql).toContain('NOT (q.lat = 0 AND q.lon = 0)');
		// The archive serves a device whose rows have rolled out of the buffer.
		expect(sql).toMatch(/km_positions q .*UNION ALL .*FROM km_pruned a .*LIMIT 1\) p ON true/);
		expect(sql).toContain('ST_X(a.geom) = 0 AND ST_Y(a.geom) = 0');
		// A fix stamped in the future is in neither table's answer.
		for (const t of ['q', 'a'])
			expect(sql).toContain(
				`${t}.fixtime <= (now() AT TIME ZONE 'UTC') + interval '5 minutes'`
			);
		// Every device, not the push ones alone: no filter outside the probe.
		expect(sql.split('p ON true')[1]).not.toContain('WHERE');
	});

	it('reads one named device whatever its source, for a link without a connection', async () => {
		query.mockClear();
		query.mockResolvedValue({ rows: [] });
		await latestStoredPositions({ serverId: 'alpha', deviceId: 3 });
		const [sql, params] = query.mock.calls[0];
		const where = String(sql).replace(/\s+/g, ' ').split('WHERE').at(-1);
		expect(where).toContain('d.server_id = $1 AND d.device_id = $2');
		expect(where).not.toContain('traccar');
		expect(params).toEqual(['alpha', 3]);
	});

	it('maps rows to Traccar-shaped positions; a device without a fix has none', async () => {
		query.mockResolvedValue({
			rows: [
				{
					server_id: 'osmand',
					device_id: '4',
					name: 'Phone',
					id: '1735689600000',
					fix_time: '2025-01-01T00:00:00.000Z',
					server_time: '2025-01-01T00:00:01.000Z',
					lat: 47,
					lon: 8,
					speed: 2,
					course: null,
					altitude: 400,
					accuracy: 5,
					attributes: '{"batteryLevel":80}'
				},
				{ server_id: 'osmand', device_id: '5', name: 'Quiet', id: null }
			]
		});
		const [a, b] = await latestStoredPositions();
		expect(a.position).toMatchObject({
			id: 1735689600000,
			deviceId: 4,
			fixTime: '2025-01-01T00:00:00.000Z',
			serverTime: '2025-01-01T00:00:01.000Z',
			latitude: 47,
			longitude: 8,
			speed: 2,
			course: null,
			valid: true,
			attributes: { batteryLevel: 80 }
		});
		expect(b).toEqual({ serverId: 'osmand', deviceId: 5, name: 'Quiet', position: null });
	});

	it('marks what is not a live source: an upstream device and a file have a stored place', async () => {
		const row = {
			server_id: 'alpha',
			name: 'x',
			id: '1',
			fix_time: '2025-01-01T00:00:00.000Z',
			server_time: null,
			lat: 47,
			lon: 8
		};
		query.mockResolvedValue({
			rows: [
				{ ...row, device_id: '1', source: 'traccar', push: false },
				{ ...row, device_id: '2', source: 'import', push: true },
				{ ...row, device_id: '3', source: 'osmand', push: true }
			]
		});
		const [upstream, file, phone] = await latestStoredPositions();
		expect(upstream).toMatchObject({ positionOnly: true, position: { stored: true } });
		expect(upstream.position).not.toHaveProperty('serverTime');
		expect(file.position?.stored).toBe(true);
		expect(file.positionOnly).toBeUndefined();
		expect(phone.position).not.toHaveProperty('stored');
	});
});
