import { describe, expect, it, vi } from 'vitest';

// A lapsed account's links are paused, not ended: nobody else's edit may end them.
// The two tables are a few objects; the statements' own WHERE clauses are applied.
const accounts = new Map<number, { expired: boolean }>([
	[1, { expired: false }],
	[2, { expired: false }]
]);
const links = [
	{ by: 1, revoked: false },
	{ by: 2, revoked: false }
];
/** Every account holds its devices; the lookup also wants it not expired. */
const works = (l: (typeof links)[number]) => !l.revoked && !accounts.get(l.by)!.expired;

async function run(sql: string, params: unknown[] = []) {
	if (/UPDATE km_users/.test(sql)) {
		const a = accounts.get(params[0] as number)!;
		const wasBlocked = a.expired;
		const until = params[5] as Date | null;
		a.expired = !!until && until.getTime() <= Date.now();
		return { rowCount: 1, rows: [{ was_blocked: wasBlocked }] };
	}
	if (/UPDATE km_share_tokens/.test(sql)) {
		const sweep = /NOT EXISTS/.test(sql);
		for (const l of links) {
			if (/created_by = \$1/.test(sql) && l.by !== params[0]) continue;
			// Every account holds its devices: a sweep ends nothing, unless it also
			// asked for one not expired.
			if (sweep && !(/expires_at/.test(sql) && accounts.get(l.by)!.expired)) continue;
			l.revoked = true;
		}
	}
	return { rowCount: 0, rows: [] };
}
vi.mock('$lib/server/storage/kalamapsDb', () => ({
	kmQuery: (sql: string, params?: unknown[]) => run(sql, params),
	kmTransaction: (fn: (c: unknown) => Promise<unknown>) => fn({ query: run })
}));

import { updateUser } from '../../../src/lib/server/users';

const fields = {
	name: 'N',
	email: '',
	isAdmin: false,
	disabled: false,
	expiresAt: null as Date | null,
	readonly: false
};

describe('share links of a lapsed account', () => {
	it('survive an edit of somebody else and work again with a later date', async () => {
		accounts.get(1)!.expired = true;
		expect(works(links[0])).toBe(false);
		await updateUser(2, fields);
		await updateUser(1, { ...fields, expiresAt: new Date(Date.now() + 86_400_000) });
		expect(works(links[0])).toBe(true);
	});

	it('are ended by a disable, for that account alone', async () => {
		await updateUser(1, { ...fields, disabled: true });
		expect(links.map((l) => l.revoked)).toEqual([true, false]);
	});
});
