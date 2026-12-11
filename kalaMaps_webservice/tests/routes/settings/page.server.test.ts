import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/server/storage/kalamapsDb', () => ({ kmQuery: vi.fn() }));

import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { load } from '../../../src/routes/(protected)/settings/+page.server';

const kmQueryMock = vi.mocked(kmQuery);

async function target(isAdmin: boolean): Promise<string> {
	try {
		await load({ locals: { user: { isAdmin } } } as never);
	} catch (e) {
		const r = e as { status: number; location: string };
		expect(r.status).toBe(302);
		return r.location;
	}
	throw new Error('load did not redirect');
}

describe('/settings landing redirect', () => {
	beforeEach(() => kmQueryMock.mockReset());

	it('admin with a connection lands on System', async () => {
		kmQueryMock.mockResolvedValueOnce({ rowCount: 1, rows: [{}] } as never);
		expect(await target(true)).toBe('/settings/system');
	});

	it('admin without a connection lands on Connections', async () => {
		kmQueryMock.mockResolvedValueOnce({ rowCount: 0, rows: [] } as never);
		expect(await target(true)).toBe('/settings/connections');
	});

	it('non-admin lands on System without querying connections', async () => {
		expect(await target(false)).toBe('/settings/system');
		expect(kmQueryMock).not.toHaveBeenCalled();
	});
});
