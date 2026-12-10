import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createHash } from 'node:crypto';

// The rule reads and writes km_users / km_sessions only through kmQuery: mock that
// edge, so the state rule, password verify and hashing run for real.
vi.mock('$lib/server/storage/kalamapsDb', () => ({
	kmQuery: vi.fn()
}));

import { kmQuery } from '$lib/server/storage/kalamapsDb';
import {
	changeOwnPassword,
	ownPasswordState,
	OWN_PASSWORD_MESSAGES
} from '../../../../src/lib/server/security/ownPassword';
import {
	_resetForTests,
	recordPasswordFailure
} from '../../../../src/lib/server/security/rateLimiter';
import { hashPassword, verifyPassword } from '../../../../src/lib/server/security/password';

// Real scrypt at N=2^17 (about 0.3 s each, more under a loaded full run): do not rely on the 5 s default.
vi.setConfig({ testTimeout: 20_000 });

const kmQueryMock = vi.mocked(kmQuery);

function flat(sql: string): string {
	return sql.replace(/\s+/g, ' ').trim();
}

function account(fields: { password_hash: string | null; readonly?: boolean; is_admin?: boolean }) {
	return {
		rowCount: 1,
		rows: [{ readonly: false, is_admin: false, ...fields }]
	} as never;
}

let oldHash: string;

beforeEach(async () => {
	_resetForTests();
	kmQueryMock.mockReset();
	oldHash ??= await hashPassword('old-secret');
});

describe('ownPasswordState', () => {
	it('allowed for a local account that is not readonly', async () => {
		kmQueryMock.mockResolvedValueOnce(account({ password_hash: oldHash }));
		expect(await ownPasswordState(7)).toBe('allowed');
		expect(flat(kmQueryMock.mock.calls[0][0] as string)).toContain('FROM km_users WHERE id = $1');
		expect(kmQueryMock.mock.calls[0][1]).toEqual([7]);
	});

	it('forbidden when an administrator set readonly', async () => {
		kmQueryMock.mockResolvedValueOnce(account({ password_hash: oldHash, readonly: true }));
		expect(await ownPasswordState(7)).toBe('forbidden');
	});

	it('readonly does not bind an administrator (as in Traccar)', async () => {
		kmQueryMock.mockResolvedValueOnce(
			account({ password_hash: oldHash, readonly: true, is_admin: true })
		);
		expect(await ownPasswordState(7)).toBe('allowed');
	});

	it('none for an account without a local password', async () => {
		kmQueryMock.mockResolvedValueOnce(account({ password_hash: null }));
		expect(await ownPasswordState(7)).toBe('none');
	});
});

describe('changeOwnPassword', () => {
	it('allowed: writes the new hash guarded by the old one and ends the other sessions', async () => {
		kmQueryMock
			.mockResolvedValueOnce(account({ password_hash: oldHash }))
			.mockResolvedValueOnce({ rowCount: 1, rows: [] } as never) // UPDATE km_users
			.mockResolvedValueOnce({ rowCount: 2, rows: [] } as never); // DELETE km_sessions

		const r = await changeOwnPassword(7, 'my-token', 'old-secret', 'new-secret', '1.2.3.4');
		expect(r).toEqual({ ok: true, endedSessions: 2 });

		const [updSql, updParams] = kmQueryMock.mock.calls[1] as [string, unknown[]];
		expect(flat(updSql)).toContain('UPDATE km_users SET password_hash = $3');
		// The write repeats the rule: a switch flipped in between is not overrun.
		expect(flat(updSql)).toContain('password_hash = $2 AND (NOT readonly OR is_admin)');
		expect(updParams[0]).toBe(7);
		expect(updParams[1]).toBe(oldHash);
		expect(await verifyPassword('new-secret', updParams[2] as string)).toBe(true);

		const [delSql, delParams] = kmQueryMock.mock.calls[2] as [string, unknown[]];
		expect(flat(delSql)).toBe('DELETE FROM km_sessions WHERE user_id = $1 AND token_hash <> $2');
		// The caller's own session is kept: only its hash is compared, never the raw token.
		expect(delParams).toEqual([7, createHash('sha256').update('my-token').digest('hex')]);
	});

	it('forbidden: refused before any check of the password, nothing written', async () => {
		kmQueryMock.mockResolvedValueOnce(account({ password_hash: oldHash, readonly: true }));
		const r = await changeOwnPassword(7, 'my-token', 'old-secret', 'new-secret', '1.2.3.4');
		expect(r).toEqual({ ok: false, status: 403, message: OWN_PASSWORD_MESSAGES.forbidden });
		expect(kmQueryMock).toHaveBeenCalledTimes(1);
	});

	it('no local password: refused, nothing written', async () => {
		kmQueryMock.mockResolvedValueOnce(account({ password_hash: null }));
		const r = await changeOwnPassword(7, 'my-token', '', 'new-secret', '1.2.3.4');
		expect(r).toEqual({ ok: false, status: 403, message: OWN_PASSWORD_MESSAGES.none });
		expect(kmQueryMock).toHaveBeenCalledTimes(1);
	});

	it('wrong current password: plain refusal, nothing written', async () => {
		kmQueryMock.mockResolvedValueOnce(account({ password_hash: oldHash }));
		const r = await changeOwnPassword(7, 'my-token', 'not-it', 'new-secret', '1.2.3.4');
		expect(r).toEqual({ ok: false, status: 400, message: OWN_PASSWORD_MESSAGES.wrongCurrent });
		expect(kmQueryMock).toHaveBeenCalledTimes(1);
	});

	it('empty current password counts as wrong', async () => {
		kmQueryMock.mockResolvedValueOnce(account({ password_hash: oldHash }));
		const r = await changeOwnPassword(7, 'my-token', '', 'new-secret', '1.2.3.4');
		expect(r).toMatchObject({ ok: false, message: OWN_PASSWORD_MESSAGES.wrongCurrent });
	});

	it('too short: refused, nothing written', async () => {
		kmQueryMock.mockResolvedValueOnce(account({ password_hash: oldHash }));
		const r = await changeOwnPassword(7, 'my-token', 'old-secret', 'short7!', '1.2.3.4');
		expect(r).toEqual({ ok: false, status: 400, message: OWN_PASSWORD_MESSAGES.tooShort });
		expect(kmQueryMock).toHaveBeenCalledTimes(1);
	});

	it('account changed between read and write: no sessions ended', async () => {
		kmQueryMock
			.mockResolvedValueOnce(account({ password_hash: oldHash }))
			.mockResolvedValueOnce({ rowCount: 0, rows: [] } as never);
		const r = await changeOwnPassword(7, 'my-token', 'old-secret', 'new-secret', '1.2.3.4');
		expect(r).toMatchObject({ ok: false, status: 409 });
		expect(kmQueryMock).toHaveBeenCalledTimes(2);
	});
});

describe('changeOwnPassword limiting', () => {
	it('stops checking the current password after repeated failures from one address', async () => {
		for (let i = 0; i < 19; i++) recordPasswordFailure('1.2.3.4');
		kmQueryMock.mockResolvedValueOnce(account({ password_hash: oldHash }));
		expect(await changeOwnPassword(7, 't', 'not-it', 'new-secret', '1.2.3.4')).toMatchObject({
			ok: false,
			status: 400
		}); // the 20th failure
		kmQueryMock.mockResolvedValueOnce(account({ password_hash: oldHash }));
		const blocked = await changeOwnPassword(7, 't', 'old-secret', 'new-secret', '1.2.3.4');
		expect(blocked).toMatchObject({ ok: false, status: 429 });
		kmQueryMock.mockResolvedValueOnce(account({ password_hash: oldHash }));
		kmQueryMock.mockResolvedValue({ rowCount: 1, rows: [] } as never);
		const other = await changeOwnPassword(7, 't', 'old-secret', 'new-secret', '5.6.7.8');
		expect(other.ok).toBe(true);
	});

	it('counts before the scrypt: 25 parallel wrong guesses get 20 checks and 5 refusals', async () => {
		kmQueryMock.mockResolvedValue(account({ password_hash: oldHash }));
		const results = await Promise.all(
			Array.from({ length: 25 }, (_, i) =>
				changeOwnPassword(7, 't', `wrong-${i}`, 'new-secret', '1.2.3.4')
			)
		);
		const statuses = results.map((r) => (r.ok ? 200 : r.status));
		expect(statuses.filter((s) => s === 400)).toHaveLength(20);
		expect(statuses.filter((s) => s === 429)).toHaveLength(5);
	}, 30_000);

	it('a right current password leaves the address budget as it was', async () => {
		kmQueryMock.mockResolvedValue(account({ password_hash: oldHash }));
		for (let i = 0; i < 18; i++) recordPasswordFailure('1.2.3.4');
		for (let i = 0; i < 4; i++) {
			expect((await changeOwnPassword(7, 't', 'old-secret', 'new-secret', '1.2.3.4')).ok).toBe(true);
		}
	});
});
