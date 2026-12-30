import { createHash } from 'node:crypto';
import { describe, it, expect, vi } from 'vitest';

// The socket's upgrade: the cookies of the request, then the first of them this database holds.
const hash = (t: string) => createHash('sha256').update(t).digest('hex');
const query = vi.hoisted(() => vi.fn());
vi.mock('pg', () => ({
	default: {
		Pool: class {
			query = query;
			on() {}
		}
	}
}));

import { sessionCandidates } from '../../../src/lib/shared/cookies';
import { sessionUser } from '../../../src/lib/shared/relayDb';

describe('sessionUser', () => {
	it("finds the session under another port's name, in one statement", async () => {
		query.mockResolvedValue({
			rowCount: 1,
			rows: [{ token_hash: hash('mine'), id: '7', is_admin: false, oidc_issuer: null }]
		});
		const jar = [
			{ name: 'km_session_1002', value: 'theirs' },
			{ name: 'km_session_1001', value: 'mine' }
		];
		// The socket's host is another than the page's: no name is "this port's".
		const tokens = sessionCandidates(jar, 'proxy.example.org').map((c) => c.value);
		const user = await sessionUser(tokens);
		expect(user).toMatchObject({ id: 7, token: 'mine' });
		expect(query).toHaveBeenCalledTimes(1);
		expect(query.mock.calls[0][1]).toEqual([[hash('theirs'), hash('mine')]]);
	});
});
