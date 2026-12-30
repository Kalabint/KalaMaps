import { describe, it, expect, vi, beforeEach } from 'vitest';

const { streamDriveGpx, requireDeviceParam, kmQuery } = vi.hoisted(() => ({
	streamDriveGpx: vi.fn(),
	requireDeviceParam: vi.fn(),
	kmQuery: vi.fn()
}));
vi.mock('$lib/server/deviceExport', async (original) => ({
	fileStream: (await original<typeof import('$lib/server/deviceExport')>()).fileStream,
	streamDriveGpx
}));
vi.mock('$lib/server/security/permissions', () => ({ requireDeviceParam }));
vi.mock('$lib/server/storage/kalamapsDb', () => ({ kmQuery }));

import { GET } from '../../../src/routes/(protected)/api/drives/export/+server';

const WINDOW = 'from=2026-11-14T07:00:00Z&to=2026-11-14T08:00:00Z';
const get = (query: string) =>
	GET({ url: new URL(`http://km.test/api/drives/export?${query}`) } as never);

beforeEach(() => {
	vi.clearAllMocks();
	requireDeviceParam.mockResolvedValue({ serverId: 'a1b2', deviceId: 30 });
	kmQuery.mockResolvedValue({ rows: [{ name: 'Cart' }] });
	streamDriveGpx.mockImplementation(async (...a) => a.at(-1)('<gpx/>'));
});

describe('GET /api/drives/export', () => {
	it('streams the window, everything on and unnamed unless asked otherwise', async () => {
		const res = await get(WINDOW);
		expect(await res.text()).toBe('<gpx/>');
		expect(res.headers.get('content-type')).toContain('application/gpx+xml');
		expect(streamDriveGpx).toHaveBeenCalledWith(
			'a1b2',
			30,
			new Date('2026-11-14T07:00:00Z'),
			new Date('2026-11-14T08:00:00Z'),
			null,
			{ times: true, speed: true, height: true, other: false },
			expect.any(Function)
		);
		expect(res.headers.get('content-disposition')).toBe(
			"attachment; filename*=UTF-8''kalamaps-drive-2026-11-14.gpx"
		);
		expect(kmQuery).not.toHaveBeenCalled();
	});

	it('takes the switches, and looks the name up for name=1', async () => {
		kmQuery.mockResolvedValue({ rows: [{ name: 'Öl / Cart' }] });
		const res = await get(`${WINDOW}&times=0&speed=0&height=0&name=1&other=1`);
		await res.text();
		expect(res.headers.get('content-disposition')).toContain('%C3%96l-Cart%202026-11-14.gpx');
		const [, , , , name, parts] = streamDriveGpx.mock.calls[0];
		expect(name).toBe('Öl / Cart');
		expect(parts).toEqual({ times: false, speed: false, height: false, other: true });
		expect(kmQuery.mock.calls[0][1]).toEqual(['a1b2', 30]);
	});

	it('reads nothing for a device the account may not see', async () => {
		requireDeviceParam.mockRejectedValue({ status: 403 });
		await expect(get(`${WINDOW}&name=1`)).rejects.toMatchObject({ status: 403 });
		expect(kmQuery).not.toHaveBeenCalled();
		expect(streamDriveGpx).not.toHaveBeenCalled();
	});

	it.each([
		'',
		'from=2026-11-14T08:00:00Z&to=2026-11-14T07:00:00Z',
		'from=2026-11-01T00:00:00Z&to=2026-11-14T00:00:00Z'
	])('400 for the window "%s"', async (query) => {
		await expect(get(query)).rejects.toMatchObject({ status: 400 });
		expect(streamDriveGpx).not.toHaveBeenCalled();
	});
});
