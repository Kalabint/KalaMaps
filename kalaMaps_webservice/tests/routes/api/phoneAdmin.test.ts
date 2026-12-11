import { describe, it, expect, vi, beforeEach } from 'vitest';

// The permission rule and the validation are under test, so the DB-touching edges are mocked.
vi.mock('$lib/server/osmand', () => ({
	createPhone: vi.fn(),
	dismissPhone: vi.fn(),
	serverId: () => 'osmand'
}));
vi.mock('$lib/server/security/audit', () => ({ audit: vi.fn().mockResolvedValue(undefined) }));

import { POST as addPhone } from '../../../src/routes/(protected)/api/devices/phone/+server';
import { POST as dismiss } from '../../../src/routes/(protected)/api/devices/[id]/dismiss/+server';
import { createPhone, dismissPhone } from '$lib/server/osmand';
import { audit } from '$lib/server/security/audit';

const createMock = vi.mocked(createPhone);
const dismissMock = vi.mocked(dismissPhone);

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
