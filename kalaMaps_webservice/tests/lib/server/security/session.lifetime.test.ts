import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../src/lib/server/storage/kalamapsDb', () => ({ kmQuery: vi.fn() }));

import { kmQuery } from '../../../../src/lib/server/storage/kalamapsDb';
import { validateSession } from '../../../../src/lib/server/security/session';

const kmQueryMock = vi.mocked(kmQuery);
const flat = (s: unknown) => String(s).replace(/\s+/g, ' ');

beforeEach(() => kmQueryMock.mockReset());

describe('validateSession', () => {
	it('never extends the session: one SELECT, whatever the remaining life', async () => {
		kmQueryMock.mockResolvedValue({
			rowCount: 1,
			rows: [
				{
					id: '7',
					username: 'kala',
					name: 'Kala',
					email: '',
					is_admin: false,
					oidc_sub: null,
					oidc_issuer: null,
					prefs: {},
					expires_at: new Date(Date.now() + 86_400_000)
				}
			]
		} as never);
		const user = await validateSession('tok');
		expect(user?.id).toBe(7);
		expect(kmQueryMock).toHaveBeenCalledTimes(1);
		expect(flat(kmQueryMock.mock.calls[0][0])).not.toContain('UPDATE');
	});

	it('bounds a session by created_at + 7 days as well as expires_at', async () => {
		kmQueryMock.mockResolvedValue({ rowCount: 0, rows: [] } as never);
		expect(await validateSession('tok')).toBeNull();
		const sql = flat(kmQueryMock.mock.calls[0][0]);
		expect(sql).toContain('s.expires_at > now()');
		expect(sql).toContain("s.created_at > now() - interval '7 days'");
	});
});
