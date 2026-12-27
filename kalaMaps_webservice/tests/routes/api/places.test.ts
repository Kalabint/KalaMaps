import { beforeEach, describe, expect, it, vi } from 'vitest';
import { keyMayCall } from '$lib/server/api/catalog';

const sql = vi.hoisted(() => ({
	kmQuery: vi.fn(),
	kmQueryLong: vi.fn(),
	kmTransaction: vi.fn()
}));
vi.mock('$lib/server/storage/kalamapsDb', () => sql);

import { PUT, DELETE } from '../../../src/routes/(protected)/api/places/[id]/+server';
import { GET } from '../../../src/routes/(protected)/api/places/+server';

const event = (userId: number, id = '7', body?: unknown) =>
	({
		locals: { user: { id: userId } },
		params: { id },
		request: new Request('http://test/api/places', {
			method: body ? 'PUT' : 'GET',
			body: body ? JSON.stringify(body) : undefined
		})
	}) as never;

beforeEach(() => {
	sql.kmQuery.mockReset().mockResolvedValue({ rows: [], rowCount: 0 });
});

describe('/api/places', () => {
	it('lists, changes and deletes the rows of the session user only', async () => {
		await GET(event(3));
		await expect(PUT(event(3, '7', { name: 'A', lat: 1, lon: 2 }))).rejects.toMatchObject({
			status: 404
		});
		await expect(DELETE(event(3))).rejects.toMatchObject({ status: 404 });
		for (const [text, params] of sql.kmQuery.mock.calls) {
			expect(text).toMatch(/user_id = \$1/);
			expect(params[0]).toBe(3);
		}
		expect(sql.kmQuery).toHaveBeenCalledTimes(3);
	});

	it('is open to access keys for reading only', () => {
		expect(keyMayCall('GET', '/(protected)/api/places', {})).toBe(true);
		expect(keyMayCall('POST', '/(protected)/api/places', {})).toBe(false);
		expect(keyMayCall('PUT', '/(protected)/api/places/[id]', {})).toBe(false);
		expect(keyMayCall('DELETE', '/(protected)/api/places/[id]', {})).toBe(false);
	});
});
