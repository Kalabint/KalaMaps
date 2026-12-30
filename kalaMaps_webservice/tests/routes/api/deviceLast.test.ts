import { describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ queryLastFix: vi.fn(), querySatelliteTime: vi.fn() }));
vi.mock('$lib/server/storage/lastFix', () => ({
	queryLastFix: m.queryLastFix,
	querySatelliteTime: m.querySatelliteTime
}));
vi.mock('$lib/server/security/permissions', () => ({
	requireDeviceIdParam: vi.fn(async () => ({ serverId: 'a', deviceId: 1 }))
}));

import { GET } from '../../../src/routes/(protected)/api/devices/[id]/last/+server';

const speedOf = async (speedKmh: number | null) => {
	m.queryLastFix.mockResolvedValue({ ts: 0, speedKmh });
	const res = await GET({} as never);
	return (await res.json()).fix.speedKmh;
};

describe('GET /api/devices/[id]/last', () => {
	it('rounds the speed to 0.1 km/h and keeps a missing one missing', async () => {
		expect(await speedOf(27.86399294112)).toBe(27.9);
		expect(await speedOf(0)).toBe(0);
		expect(await speedOf(null)).toBeNull();
	});

	it('passes the time of the newest fix with satellites through', async () => {
		m.queryLastFix.mockResolvedValue({ ts: 5000, speedKmh: null });
		const satTs = async () => (await (await GET({} as never)).json()).fix.satTs;
		m.querySatelliteTime.mockResolvedValue(1000);
		expect(await satTs()).toBe(1000);
		m.querySatelliteTime.mockResolvedValue(null);
		expect(await satTs()).toBeNull();
	});
});
