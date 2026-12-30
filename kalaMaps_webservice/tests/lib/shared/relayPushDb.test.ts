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

import { latestPushPositions } from '../../../src/lib/shared/relayDb';

describe('latestPushPositions', () => {
	it('selects push devices by the loader rule, one lateral probe per device', async () => {
		query.mockResolvedValue({ rows: [] });
		await latestPushPositions();
		const sql = String(query.mock.calls[0][0]).replace(/\s+/g, ' ');
		expect(sql).toContain("d.source <> 'traccar'");
		expect(sql).toContain('NOT d.disabled');
		expect(sql).toContain('NOT EXISTS (SELECT 1 FROM km_connections');
		expect(sql).toContain('ORDER BY q.fixtime DESC LIMIT 1');
		expect(sql).toContain('is_spike IS NOT TRUE');
		expect(sql).not.toMatch(/km_pruned/);
	});

	it('reads one named device whatever its source, for a link without a connection', async () => {
		query.mockClear();
		query.mockResolvedValue({ rows: [] });
		await latestPushPositions({ serverId: 'alpha', deviceId: 3 });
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
		const [a, b] = await latestPushPositions();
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
});
