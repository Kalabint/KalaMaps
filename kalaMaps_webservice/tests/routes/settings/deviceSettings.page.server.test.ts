import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ kmQuery: vi.fn(), queryRecentValues: vi.fn(async () => ({})) }));
vi.mock('$lib/server/storage/kalamapsDb', () => ({
	kmQuery: m.kmQuery,
	// the details' one read
	kmTransaction: (fn: (db: unknown) => unknown) =>
		fn({
			query: async () => ({
				rows: [{ source: 'traccar', name: 'Van', attributes: { model: 'M', secret: 'kept' } }]
			})
		})
}));
vi.mock('$lib/server/storage/lastFix', () => ({ queryRecentValues: m.queryRecentValues }));

vi.mock('$lib/server/settings', () => ({ getEffectiveSetting: async () => ({ interval: 60 }) }));

import { load } from '../../../src/routes/(protected)/settings/devices/[ref]/+page.server';

/** `has`: whether the grant (or for an admin, the device) is there. */
const open = (ref: string, has: boolean, isAdmin = false) => {
	m.kmQuery.mockResolvedValue({ rowCount: has ? 1 : 0, rows: [] });
	return load({ params: { ref }, locals: { user: { id: 3, isAdmin, prefs: {} } } } as never);
};

beforeEach(() => vi.clearAllMocks());

describe('who may open a device page', () => {
	it('whoever may see the device, admin or not', async () => {
		for (const admin of [false, true])
			expect(await open('a:7', true, admin)).toMatchObject({
				ref: 'a:7',
				canEdit: admin,
				qrParams: admin ? { interval: 60 } : undefined,
				details: { values: { name: 'Van', model: 'M' } }
			});
		expect(m.queryRecentValues).toHaveBeenLastCalledWith('a', 7);
	});

	it("another's device, an unknown one and a broken address answer 404, reading nothing", async () => {
		await expect(open('a:7', false)).rejects.toMatchObject({ status: 404 });
		await expect(open('a:7', false, true)).rejects.toMatchObject({ status: 404 });
		await expect(open('nonsense', true)).rejects.toMatchObject({ status: 404 });
		expect(m.queryRecentValues).not.toHaveBeenCalled();
	});
});
