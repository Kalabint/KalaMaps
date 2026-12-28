import { describe, it, expect, vi, beforeEach } from 'vitest';

// The routes' own rules: who may call them (requireAdmin) and what they answer.
// The server functions are mocked edges; the real permissions module runs.
vi.mock('$lib/server/devices', () => ({
	deleteDevice: vi.fn(),
	listDeletedMarkers: vi.fn(),
	removeDeletedMarker: vi.fn(),
	// permissions.ts (real, under test) imports these off the same module
	getAllDeviceRefs: vi.fn(),
	getUserDeviceRefs: vi.fn()
}));
vi.mock('$lib/server/deviceExport', () => ({
	streamPrunedExport: vi.fn()
}));
vi.mock('$lib/server/storage/kalamapsDb', () => ({
	kmQuery: vi.fn()
}));
vi.mock('$lib/server/security/audit', () => ({ audit: vi.fn().mockResolvedValue(undefined) }));

import { DELETE as del } from '../../../src/routes/(protected)/api/devices/[id]/+server';
import { GET as exportGet } from '../../../src/routes/(protected)/api/devices/[id]/export/+server';
import { GET as listDeleted } from '../../../src/routes/(protected)/api/devices/deleted/+server';
import { DELETE as undoMarker } from '../../../src/routes/(protected)/api/devices/deleted/[serverId]/[deviceId]/+server';
import { deleteDevice, listDeletedMarkers, removeDeletedMarker } from '$lib/server/devices';
import { streamPrunedExport } from '$lib/server/deviceExport';
import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { audit } from '$lib/server/security/audit';

const deleteMock = vi.mocked(deleteDevice);
const markersMock = vi.mocked(listDeletedMarkers);
const undoMock = vi.mocked(removeDeletedMarker);
const streamMock = vi.mocked(streamPrunedExport);
const queryMock = vi.mocked(kmQuery);

const deleted = {
	km_jobs_cancelled: 1,
	km_device_access: 3,
	km_share_tokens: 0,
	km_devices: 1
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function ev(isAdmin: boolean, opts: { body?: unknown; params?: Record<string, string>; url?: string } = {}): any {
	return {
		locals: { user: { id: 1, username: 'u', isAdmin } },
		params: opts.params ?? { id: '7' },
		url: new URL(opts.url ?? 'http://localhost/api/devices/7'),
		request: { json: async () => opts.body }
	};
}
const status = async (p: Promise<unknown>) =>
	p.then(
		(r) => (r as { status?: number }).status ?? 200,
		(e) => (e as { status?: number }).status
	);

beforeEach(() => {
	vi.clearAllMocks();
});

describe('DELETE /api/devices/[id]', () => {
	it('403 for a non-admin, nothing deleted', async () => {
		expect(await status(del(ev(false, { body: { serverId: 'srv' } })))).toBe(403);
		expect(deleteMock).not.toHaveBeenCalled();
	});

	it('admin: deletes, reports the per-table counts and the pending purge, audited', async () => {
		deleteMock.mockResolvedValue({ name: 'Van', source: 'traccar', deleted, purge: 'pending' });
		const res = await del(ev(true, { body: { serverId: 'srv' } }));
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ ok: true, deleted, purge: 'pending' });
		expect(deleteMock).toHaveBeenCalledWith('srv', 7, { id: 1 });
		expect(audit).toHaveBeenCalledOnce();
		expect(vi.mocked(audit).mock.calls[0][1]).toBe('device-delete');
		expect(vi.mocked(audit).mock.calls[0][3]).toMatchObject({ purge: 'pending' });
	});

	it('409 when the device is unknown or already deleted', async () => {
		deleteMock.mockResolvedValue(null);
		expect(await status(del(ev(true, { body: { serverId: 'srv' } })))).toBe(409);
		expect(audit).not.toHaveBeenCalled();
	});

	it('400 without a serverId', async () => {
		expect(await status(del(ev(true, { body: {} })))).toBe(400);
		expect(deleteMock).not.toHaveBeenCalled();
	});
});

describe('GET /api/devices/[id]/export', () => {
	const URL_ = 'http://localhost/api/devices/7/export?serverId=srv';
	const exportAs = async (name: string) => {
		queryMock.mockResolvedValue({ rows: [{ name }], rowCount: 1 } as never);
		streamMock.mockImplementation(async (_s, _d, _n, write) => {
			await write('<gpx>part</gpx>');
		});
		return exportGet(ev(true, { url: URL_ }));
	};

	it('403 for a non-admin, nothing streamed', async () => {
		expect(await status(exportGet(ev(false, { url: URL_ })))).toBe(403);
		expect(streamMock).not.toHaveBeenCalled();
	});

	it('409 when the device is unknown or already deleted', async () => {
		queryMock.mockResolvedValue({ rows: [], rowCount: 0 } as never);
		expect(await status(exportGet(ev(true, { url: URL_ })))).toBe(409);
		expect(streamMock).not.toHaveBeenCalled();
	});

	it('admin: streams a GPX named after the device', async () => {
		const res = await exportAs('Grün/1: "van"');
		expect(res.status).toBe(200);
		expect(res.headers.get('content-type')).toContain('application/gpx+xml');
		expect(res.headers.get('content-disposition')).toBe(
			`attachment; filename*=UTF-8''${encodeURIComponent('Grün-1- -van-.gpx')}`
		);
		expect(streamMock).toHaveBeenCalledWith('srv', 7, 'Grün/1: "van"', expect.any(Function));
		// the body is the stream the export wrote, in order
		expect(await new Response(res.body).text()).toBe('<gpx>part</gpx>');
	});

	it('a device without a name goes by its ids', async () => {
		const res = await exportAs('  ');
		expect(res.headers.get('content-disposition')).toContain('device-srv-7.gpx');
		expect(streamMock).toHaveBeenCalledWith('srv', 7, 'srv:7', expect.any(Function));
	});
});

describe('GET /api/devices/deleted', () => {
	it('403 for a non-admin', async () => {
		expect(await status(listDeleted(ev(false)))).toBe(403);
		expect(markersMock).not.toHaveBeenCalled();
	});

	it('admin: lists the markers, including whether the purge finished', async () => {
		markersMock.mockResolvedValue([
			{
				serverId: 'srv',
				deviceId: 7,
				uniqueId: null,
				deletedAt: '2026-12-15T10:00:00.000Z',
				deletedBy: 'u',
				purgedAt: '2026-12-15T10:05:00.000Z'
			}
		]);
		const res = await listDeleted(ev(true));
		expect(await res.json()).toEqual({
			deleted: [
				{
					serverId: 'srv',
					deviceId: 7,
					uniqueId: null,
					deletedAt: '2026-12-15T10:00:00.000Z',
					deletedBy: 'u',
					purgedAt: '2026-12-15T10:05:00.000Z'
				}
			]
		});
	});
});

describe('DELETE /api/devices/deleted/[serverId]/[deviceId]', () => {
	const markerEv = (isAdmin: boolean, params: Record<string, string> = {}) =>
		ev(isAdmin, { params: { serverId: 'srv', deviceId: '7', ...params } });

	it('403 for a non-admin', async () => {
		expect(await status(undoMarker(markerEv(false)))).toBe(403);
		expect(undoMock).not.toHaveBeenCalled();
	});

	it('admin: lifts the marker, audited', async () => {
		undoMock.mockResolvedValue('lifted');
		expect(await status(undoMarker(markerEv(true)))).toBe(200);
		expect(undoMock).toHaveBeenCalledWith('srv', 7);
		expect(vi.mocked(audit).mock.calls[0][1]).toBe('device-delete-undo');
	});

	it('409 while the purge is still running, nothing lifted', async () => {
		undoMock.mockResolvedValue('purging');
		expect(await status(undoMarker(markerEv(true)))).toBe(409);
		expect(audit).not.toHaveBeenCalled();
	});

	it('404 when no marker exists', async () => {
		undoMock.mockResolvedValue('absent');
		expect(await status(undoMarker(markerEv(true)))).toBe(404);
		expect(audit).not.toHaveBeenCalled();
	});
});