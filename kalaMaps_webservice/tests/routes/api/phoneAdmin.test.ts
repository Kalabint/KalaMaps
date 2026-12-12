import { describe, it, expect, vi, beforeEach } from 'vitest';

// The permission rule and the validation are under test, so the DB-touching edges are mocked.
vi.mock('$lib/server/osmand', () => ({
	createPhone: vi.fn(),
	dismissPhone: vi.fn(),
	editPhone: vi.fn(),
	serverId: () => 'osmand'
}));
vi.mock('$lib/server/security/audit', () => ({ audit: vi.fn().mockResolvedValue(undefined) }));

import { POST as addPhone } from '../../../src/routes/(protected)/api/devices/phone/+server';
import { POST as dismiss } from '../../../src/routes/(protected)/api/devices/[id]/dismiss/+server';
import { PATCH as editRoute } from '../../../src/routes/(protected)/api/devices/[id]/phone/+server';
import { createPhone, dismissPhone, editPhone } from '$lib/server/osmand';
import { audit } from '$lib/server/security/audit';

const createMock = vi.mocked(createPhone);
const dismissMock = vi.mocked(dismissPhone);
const editMock = vi.mocked(editPhone);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function ev(isAdmin: boolean, body: unknown, params: Record<string, string> = {}): any {
	return {
		locals: { user: { id: 1, username: 'u', isAdmin } },
		params,
		request: { json: async () => body }
	};
}
const status = async (p: Promise<Response>) =>
	p.then(
		(r) => r.status,
		(e) => e.status
	);

beforeEach(() => {
	createMock.mockReset();
	dismissMock.mockReset();
	editMock.mockReset();
	vi.mocked(audit).mockClear();
});

describe('POST /api/devices/phone', () => {
	it('403 for a non-admin, nothing created', async () => {
		expect(await status(addPhone(ev(false, { name: 'p', uniqueId: 'abc' })))).toBe(403);
		expect(createMock).not.toHaveBeenCalled();
	});

	it('admin: 201, device created and audited, name trimmed', async () => {
		createMock.mockResolvedValue({ deviceId: 4 });
		const res = await addPhone(ev(true, { name: '  Kala phone ', uniqueId: 'ab.c_1-Z' }));
		expect(res.status).toBe(201);
		expect(await res.json()).toMatchObject({ serverId: 'osmand', deviceId: 4, name: 'Kala phone' });
		expect(createMock).toHaveBeenCalledWith('Kala phone', 'ab.c_1-Z');
		expect(audit).toHaveBeenCalled();
	});

	it.each([
		['empty name', { name: '  ', uniqueId: 'abc' }],
		['long name', { name: 'x'.repeat(101), uniqueId: 'abc' }],
		['empty id', { name: 'p', uniqueId: '' }],
		['long id', { name: 'p', uniqueId: 'a'.repeat(65) }],
		['bad id chars', { name: 'p', uniqueId: 'a b' }],
		['id with slash', { name: 'p', uniqueId: 'a/b' }],
		['non-string id', { name: 'p', uniqueId: 5 }],
		['no body', null]
	])('400 for %s', async (_n, body) => {
		expect(await status(addPhone(ev(true, body)))).toBe(400);
		expect(createMock).not.toHaveBeenCalled();
	});

	it('409 when the identifier exists (pending or not): nothing is taken over', async () => {
		createMock.mockResolvedValue(null);
		expect(await status(addPhone(ev(true, { name: 'p', uniqueId: 'abc' })))).toBe(409);
		expect(audit).not.toHaveBeenCalled();
	});
});

describe('POST /api/devices/[id]/dismiss', () => {
	it('403 for a non-admin', async () => {
		expect(await status(dismiss(ev(false, { serverId: 'osmand' }, { id: '3' })))).toBe(403);
		expect(dismissMock).not.toHaveBeenCalled();
	});

	it('admin: ok, audited', async () => {
		dismissMock.mockResolvedValue({ name: 'Kala phone', uniqueId: 'abc' });
		const res = await dismiss(ev(true, { serverId: 'osmand' }, { id: '3' }));
		expect(res.status).toBe(200);
		expect(dismissMock).toHaveBeenCalledWith(3, 'osmand');
		expect(audit).toHaveBeenCalledWith(
			expect.anything(),
			'phone-dismiss',
			'device:osmand:3',
			{ name: 'Kala phone', uniqueId: 'abc' }
		);
	});

	it('409 when the device has data or is not a pending OsmAnd one; 404 when missing', async () => {
		dismissMock.mockResolvedValue('refused');
		expect(await status(dismiss(ev(true, { serverId: 'osmand' }, { id: '3' })))).toBe(409);
		dismissMock.mockResolvedValue('missing');
		expect(await status(dismiss(ev(true, { serverId: 'osmand' }, { id: '3' })))).toBe(404);
		expect(audit).not.toHaveBeenCalled();
	});

	it('400 for a bad id or a missing serverId', async () => {
		expect(await status(dismiss(ev(true, { serverId: 'osmand' }, { id: 'x' })))).toBe(400);
		expect(await status(dismiss(ev(true, {}, { id: '3' })))).toBe(400);
	});
});

describe('PATCH /api/devices/[id]/phone', () => {
	const body = { serverId: 'osmand', name: ' New ', uniqueId: 'new1' };
	const params = { id: '3' };

	it('403 for a non-admin', async () => {
		expect(await status(editRoute(ev(false, body, params)))).toBe(403);
		expect(editMock).not.toHaveBeenCalled();
	});

	it('admin: updates, keeps the device id, audits old and new', async () => {
		editMock.mockResolvedValue({ old: { name: 'Old', uniqueId: 'old1' }, name: 'New', uniqueId: 'new1' });
		const res = await editRoute(ev(true, body, params));
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ serverId: 'osmand', deviceId: 3, name: 'New', uniqueId: 'new1' });
		expect(editMock).toHaveBeenCalledWith(3, 'osmand', { name: 'New', uniqueId: 'new1' });
		expect(audit).toHaveBeenCalledWith(expect.anything(), 'phone-edit', 'device:osmand:3', {
			old: { name: 'Old', uniqueId: 'old1' },
			new: { name: 'New', uniqueId: 'new1' }
		});
	});

	it.each([
		['empty name', { serverId: 'osmand', name: ' ' }],
		['long name', { serverId: 'osmand', name: 'x'.repeat(101) }],
		['bad id chars', { serverId: 'osmand', uniqueId: 'a b' }],
		['long id', { serverId: 'osmand', uniqueId: 'a'.repeat(65) }],
		['non-string id', { serverId: 'osmand', uniqueId: 5 }],
		['nothing to change', { serverId: 'osmand' }],
		['no serverId', { name: 'x' }],
		['no body', null]
	])('400 for %s', async (_n, b) => {
		expect(await status(editRoute(ev(true, b, params)))).toBe(400);
		expect(editMock).not.toHaveBeenCalled();
	});

	it('400 for a bad device id', async () => {
		expect(await status(editRoute(ev(true, body, { id: 'x' })))).toBe(400);
	});

	it('400 for a non-osmand device, 404 when missing, 409 when the identifier is taken; no audit', async () => {
		editMock.mockResolvedValue('refused');
		expect(await status(editRoute(ev(true, body, params)))).toBe(400);
		editMock.mockResolvedValue('missing');
		expect(await status(editRoute(ev(true, body, params)))).toBe(404);
		editMock.mockResolvedValue('taken');
		expect(await status(editRoute(ev(true, body, params)))).toBe(409);
		expect(audit).not.toHaveBeenCalled();
	});
});
