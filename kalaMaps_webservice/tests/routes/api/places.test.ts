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
import {
	GET as DISMISSED,
	POST as DISMISS
} from '../../../src/routes/(protected)/api/places/dismissed/+server';
import { DELETE as RESTORE } from '../../../src/routes/(protected)/api/places/dismissed/[id]/+server';
import { PLACES_MAX } from '$lib/utils/places';

const event = (userId: number, id = '7', body?: unknown) =>
	({
		locals: { user: { id: userId } },
		params: { id },
		request: new Request('http://test/api/places', {
			method: body ? 'POST' : 'GET',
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

describe('/api/places/dismissed', () => {
	const circle = { lat: 1, lon: 2, radiusM: 80 };
	const client = { query: vi.fn() };
	const holding = (n: number) => {
		client.query.mockReset().mockImplementation(async (text: string) => ({
			rows: text.includes('count(*)') ? [{ n }] : [{ id: 9, ...circle }]
		}));
		sql.kmTransaction.mockImplementation((fn: (c: typeof client) => unknown) => fn(client));
	};

	it('lists and takes back the rows of the session user only', async () => {
		await DISMISSED(event(3));
		await expect(RESTORE(event(3))).rejects.toMatchObject({ status: 404 });
		await expect(RESTORE(event(3, 'x'))).rejects.toMatchObject({ status: 404 });
		expect(sql.kmQuery).toHaveBeenCalledTimes(2);
		for (const [text, params] of sql.kmQuery.mock.calls) {
			expect(text).toMatch(/km_dismissed_places WHERE user_id = \$1/);
			expect(params[0]).toBe(3);
		}
		sql.kmQuery.mockResolvedValue({ rows: [], rowCount: 1 });
		expect((await RESTORE(event(3))).status).toBe(204);
	});

	it('stores a circle for the session user, under the account lock', async () => {
		holding(PLACES_MAX - 1);
		const res = await DISMISS(event(3, '7', { ...circle, user_id: 4 }));
		expect(res.status).toBe(201);
		expect(await res.json()).toEqual({ dismissed: { id: 9, ...circle } });
		const [lock, count, insert] = client.query.mock.calls;
		expect(lock).toEqual([expect.stringContaining('FOR UPDATE'), [3]]);
		expect(count[1]).toEqual([3]);
		expect(insert[0]).toContain('INSERT INTO km_dismissed_places');
		expect(insert[1]).toEqual([3, 1, 2, 80]);
	});

	it('refuses a bad circle and one over the limit', async () => {
		holding(PLACES_MAX);
		for (const body of [{ lat: 91, lon: 2 }, { lat: 1 }, { ...circle, radiusM: 10 }])
			await expect(DISMISS(event(3, '7', body))).rejects.toMatchObject({ status: 400 });
		expect(client.query).not.toHaveBeenCalled();
		await expect(DISMISS(event(3, '7', circle))).rejects.toMatchObject({ status: 409 });
		expect(client.query).toHaveBeenCalledTimes(2);
	});

	it('is open to access keys for reading only', () => {
		expect(keyMayCall('GET', '/(protected)/api/places/dismissed', {})).toBe(true);
		expect(keyMayCall('POST', '/(protected)/api/places/dismissed', {})).toBe(false);
		expect(keyMayCall('DELETE', '/(protected)/api/places/dismissed/[id]', {})).toBe(false);
	});
});
