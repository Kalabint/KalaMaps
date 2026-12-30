import { beforeEach, describe, expect, it, vi } from 'vitest';

// The System page's env list matches /api/status/config: admins get the redacted
// list, everyone else gets [] and the page hides the section entirely.
vi.mock('$lib/server/storage/kalamapsDb', () => ({ kmQuery: vi.fn() }));

import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { load } from '../../../src/routes/(protected)/settings/system/+page.server';

const kmQueryMock = vi.mocked(kmQuery);

describe('/settings/system load', () => {
	beforeEach(() => kmQueryMock.mockReset());

	it('gives a non-admin no env entries and queries no overrides', async () => {
		const data = await load({ locals: { user: { isAdmin: false } } } as never);
		expect(data.env).toEqual([]);
		expect(data.isAdmin).toBe(false);
		expect(kmQueryMock).not.toHaveBeenCalled();
	});

	it('gives an admin the env list', async () => {
		kmQueryMock.mockResolvedValueOnce({ rowCount: 0, rows: [] } as never);
		const data = await load({ locals: { user: { isAdmin: true } } } as never);
		expect(data.env.map((e) => e.key)).toContain('POSTGRES_USER');
		expect(data.env.length).toBeGreaterThan(0);
	});
});