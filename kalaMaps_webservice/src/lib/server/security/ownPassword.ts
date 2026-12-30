import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { hashPassword, verifyPassword } from './password';
import { endOtherSessions } from './session';
import { beginPasswordAttempt, passwordAttemptOk } from './rateLimiter';

/** The same minimum the Users page applies. */
export const PASSWORD_MIN_LENGTH = 8;

/**
 * Whether the account may change its own password:
 * - `allowed`: local password, not marked readonly (or an administrator);
 * - `forbidden`: an administrator set `readonly` on the account;
 * - `none`: no local password (Traccar/OIDC account), nothing to change here.
 *
 * Traccar's rule (PermissionsService.checkEdit): `readonly` stops a
 * non-administrator from editing anything, their own user included, and
 * never applies to an administrator.
 */
export type OwnPasswordState = 'allowed' | 'forbidden' | 'none';

interface AccountRow {
	password_hash: string | null;
	readonly: boolean;
	is_admin: boolean;
}

function stateOf(row: AccountRow): OwnPasswordState {
	if (row.password_hash === null) return 'none';
	if (row.readonly && !row.is_admin) return 'forbidden';
	return 'allowed';
}

async function readAccount(userId: number): Promise<AccountRow | null> {
	const r = await kmQuery<AccountRow>(
		'SELECT password_hash, readonly, is_admin FROM km_users WHERE id = $1',
		[userId]
	);
	return r.rows[0] ?? null;
}

/** Read from the database on every call: an administrator's change applies at once. */
export async function ownPasswordState(userId: number): Promise<OwnPasswordState> {
	const row = await readAccount(userId);
	return row ? stateOf(row) : 'none';
}

export const OWN_PASSWORD_MESSAGES = {
	forbidden: 'An administrator changes this password.',
	none: 'This password is changed in Traccar.',
	wrongCurrent: 'The current password is wrong.',
	tooMany: 'Too many failed attempts, try again later',
	tooShort: `Password must be at least ${PASSWORD_MIN_LENGTH} characters`,
	changedMeanwhile: 'The account changed meanwhile. Please reload and try again.'
} as const;

export type OwnPasswordResult =
	| { ok: true; endedSessions: number }
	| { ok: false; status: 400 | 403 | 409 | 429; message: string };

/**
 * Changes the session user's own password. The rule is checked against the
 * account's current row, and the write repeats it in its WHERE clause, so an
 * administrator's switch or a password change made in between is not overrun.
 * On success every other session of the account ends; `keepToken` (the
 * caller's own session) stays signed in. `ip` is the limiter key of the client.
 */
export async function changeOwnPassword(
	userId: number,
	keepToken: string,
	currentPassword: string,
	newPassword: string,
	ip: string
): Promise<OwnPasswordResult> {
	const row = await readAccount(userId);
	const state = row ? stateOf(row) : 'none';
	if (state === 'none') return { ok: false, status: 403, message: OWN_PASSWORD_MESSAGES.none };
	if (state === 'forbidden') {
		return { ok: false, status: 403, message: OWN_PASSWORD_MESSAGES.forbidden };
	}
	const storedHash = row!.password_hash as string;

	// A stolen session could otherwise guess the current password without limit. Shares
	// the per-address failure budget with the login form. Counted before the scrypt, in
	// the same tick as the check, so parallel guesses cannot all pass it.
	if (beginPasswordAttempt(ip) > 0) {
		return { ok: false, status: 429, message: OWN_PASSWORD_MESSAGES.tooMany };
	}
	if (!currentPassword || !(await verifyPassword(currentPassword, storedHash))) {
		return { ok: false, status: 400, message: OWN_PASSWORD_MESSAGES.wrongCurrent };
	}
	passwordAttemptOk(ip);
	if (newPassword.length < PASSWORD_MIN_LENGTH) {
		return { ok: false, status: 400, message: OWN_PASSWORD_MESSAGES.tooShort };
	}

	const r = await kmQuery(
		`UPDATE km_users SET password_hash = $3
		 WHERE id = $1 AND password_hash = $2 AND (NOT readonly OR is_admin)`,
		[userId, storedHash, await hashPassword(newPassword)]
	);
	if ((r.rowCount ?? 0) === 0) {
		return { ok: false, status: 409, message: OWN_PASSWORD_MESSAGES.changedMeanwhile };
	}
	return { ok: true, endedSessions: await endOtherSessions(userId, keepToken) };
}
