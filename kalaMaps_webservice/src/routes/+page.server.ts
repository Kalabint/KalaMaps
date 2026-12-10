import { isValidRedirectPath } from '$lib/server/security/redirect';
import type { Actions, PageServerLoad } from './$types';
import { error, fail, redirect } from '@sveltejs/kit';
import { getOidcDiscovery } from '$lib/server/config';
import { resolveOidcConfig } from '$lib/server/connections';
import { env } from '$env/dynamic/public';
import { logger } from '$lib/logger';
import {
	SESSION_COOKIE,
	createSession,
	validateSession,
	cookieOptions,
	sessionCookieOptions
} from '$lib/server/security/session';
import {
	createFirstAdmin,
	createUser,
	getUserForLogin,
	localLoginAvailable,
	upgradePasswordHash,
	userCount
} from '$lib/server/users';
import { hashPassword, needsRehash, verifyPassword } from '$lib/server/security/password';
import { audit } from '$lib/server/security/audit';
import { clientAddress, clientKey } from '$lib/server/security/requestIdentity';
import {
	beginPasswordAttempt,
	cancelPasswordAttempt,
	rateLimit,
	passwordAttemptOk
} from '$lib/server/security/rateLimiter';
import { getSettingOverride } from '$lib/server/settings';
import { env as privateEnv } from '$env/dynamic/private';

async function registrationEnabled(): Promise<boolean> {
	// km_settings override wins; KM_REGISTRATION stays as fallback until removed
	const override = await getSettingOverride('webservice.registration_enabled');
	if (override !== undefined) return override === true;
	return privateEnv.KM_REGISTRATION === 'true';
}

/** Shared validation for the setup and register forms. */
function validateNewAccount(form: FormData): { username: string; password: string } | string {
	const username = String(form.get('username') ?? '').trim();
	const password = String(form.get('password') ?? '');
	const confirm = String(form.get('confirm') ?? '');
	if (!username) return 'Username is required';
	if (password.length < 8) return 'Password must be at least 8 characters';
	if (password !== confirm) return 'Passwords do not match';
	return { username, password };
}

const TOO_MANY_FAILS = 'Too many failed attempts, try again later';
const TOO_MANY_ATTEMPTS = 'Too many attempts, try again later';

/**
 * Setup and register each run a scrypt and (register) insert a row per call, so every
 * attempt counts, per client. 10 an hour: far above one person creating an account,
 * well below a scripted flood.
 */
const ACCOUNT_CREATE_MAX = 10;
const ACCOUNT_CREATE_WINDOW_MS = 60 * 60_000;
function accountCreateRetryAfter(event: Parameters<typeof clientKey>[0]): number {
	return rateLimit(
		'account-create',
		clientKey(event),
		ACCOUNT_CREATE_MAX,
		ACCOUNT_CREATE_WINDOW_MS
	);
}

export const load: PageServerLoad = async (event) => {
	const { cookies, url } = event;
	const sessionToken = cookies.get(SESSION_COOKIE);
	const redirectPath = url.searchParams.get('redirect');

	// Already logged in — skip the login page
	if (sessionToken) {
		let user = null;
		try {
			user = await validateSession(sessionToken);
		} catch (err) {
			logger.error('Login page session check failed', {
				error: err instanceof Error ? err.message : String(err)
			});
		}
		if (user) {
			throw redirect(303, isValidRedirectPath(redirectPath) ? redirectPath! : '/map');
		}
		cookies.delete(SESSION_COOKIE, cookieOptions(event));
	}

	// OIDC discovery is optional — local login must work with Traccar absent
	const oidc = await resolveOidcConfig();
	let discovery: Awaited<ReturnType<typeof getOidcDiscovery>> | null = null;
	if (oidc.enabled) {
		try {
			discovery = await getOidcDiscovery(oidc.internalBase, oidc.issuer);
		} catch {
			// Discovery failed — OIDC button is hidden, local login still works
		}
	}

	// First-run: no accounts yet — the page offers admin-account creation instead of login
	let needsSetup = false;
	try {
		needsSetup = (await userCount()) === 0;
	} catch (err) {
		logger.error('Login page user count failed', {
			error: err instanceof Error ? err.message : String(err)
		});
	}

	// Fail open: a probe error must not remove the only login path over a
	// transient DB fault. The login action re-checks these conditions anyway.
	let localLogin = true;
	try {
		localLogin = await localLoginAvailable();
	} catch (err) {
		logger.error('Login page local-login check failed', {
			error: err instanceof Error ? err.message : String(err)
		});
	}

	return {
		needsSetup,
		localLoginAvailable: localLogin,
		registrationEnabled: !needsSetup && (await registrationEnabled()),
		oidcEnabled: oidc.enabled && discovery !== null,
		oidcAuthUrl: discovery?.authorization_endpoint ?? '',
		oidcClientId: oidc.clientId,
		oidcRedirectUri: oidc.redirectUri,
		// Version + build number, no sha — the sha belongs on the System tab, not in front
		// of an unauthenticated page. Written by .githooks/post-commit from `git describe`;
		// the fallback fires only on an unstamped .env.
		version: env.PUBLIC_KALAMAPS_VERSION || 'dev'
	};
};

export const actions: Actions = {
	login: async (event) => {
		const { request, cookies } = event;
		const form = await request.formData();
		const username = String(form.get('username') ?? '').trim();
		const password = String(form.get('password') ?? '');
		const redirectPath = String(form.get('redirect') ?? '');

		if (!username || !password) {
			return fail(400, { loginError: 'Username and password are required' });
		}

		// Before any DB lookup or scrypt: a blocked guess costs nothing. The attempt is
		// counted as a failure right here, in the same tick as the check, so a parallel
		// burst cannot all pass it; a correct password takes the count back below.
		const ip = clientKey(event);
		// Own prefix: the limiter's subject space is shared with the share-link keys.
		const subject = `login:${username}`;
		if (beginPasswordAttempt(ip, subject) > 0) {
			return fail(429, { loginError: TOO_MANY_FAILS });
		}

		let user: Awaited<ReturnType<typeof getUserForLogin>>;
		let passwordOk: boolean;
		try {
			user = await getUserForLogin(username);
			// Hash check first and unconditionally: every failure path costs one scrypt.
			passwordOk = await verifyPassword(password, user?.passwordHash ?? null);
		} catch (err) {
			// No verdict was reached (database error): not a failed attempt.
			cancelPasswordAttempt(ip, subject);
			throw err;
		}
		if (!user || !passwordOk || user.disabled || user.expired) {
			const address = clientAddress(event);
			logger.warn('Local login failed', { username, ip: address });
			// Anonymous actor, the account as target: the actor is not authenticated, so
			// naming the victim as actor would blame them for the attacker's attempts.
			// The reason stays here; the client message is generic. km_audit has no
			// retention: rows per source are bounded by the limiter (blocked attempts
			// write nothing), but the table only grows, so the typed name is not stored:
			// for an unknown name it may be a password typed into the wrong field.
			const reason = !user
				? 'unknown-user'
				: !user.passwordHash
					? 'no-password'
					: !passwordOk
						? 'bad-password'
						: user.disabled
							? 'disabled'
							: 'expired';
			await audit(
				{ id: null, username: 'anonymous' },
				'login-failed',
				user ? `user:${user.id}` : '',
				{ ip: address, reason }
			);
			return fail(400, { loginError: 'Invalid username or password' });
		}

		// Re-checks the account and the hash this login verified under a row lock: a
		// password change or disable that landed meanwhile refuses the session.
		let token: string | null;
		let verifiedHash = user.passwordHash;
		try {
			token = await createSession(user.id, verifiedHash);
			if (!token) {
				// The row may have moved on while this login verified: the commonest cause is a
				// second login of an account on an older hash, whose rehash replaced the one
				// read here. Re-read once; if the account is still usable and only its hash
				// differs, the password must also match the fresh hash (a real password change
				// still refuses the old one).
				const fresh = await getUserForLogin(username);
				if (
					fresh &&
					fresh.id === user.id &&
					!fresh.disabled &&
					!fresh.expired &&
					fresh.passwordHash &&
					fresh.passwordHash !== verifiedHash &&
					(await verifyPassword(password, fresh.passwordHash))
				) {
					verifiedHash = fresh.passwordHash;
					token = await createSession(user.id, verifiedHash);
				}
			}
		} catch (err) {
			cancelPasswordAttempt(ip, subject);
			throw err;
		}
		if (!token) return fail(400, { loginError: 'Invalid username or password' });
		passwordAttemptOk(ip, subject);
		cookies.set(SESSION_COOKIE, token, sessionCookieOptions(event));
		logger.info('Local login', { userId: user.id, username });
		await audit({ id: user.id, username }, 'login');

		// The password is known right now: move a hash made with older, cheaper scrypt
		// parameters up to the current ones. Best effort, never fails the login.
		if (needsRehash(verifiedHash!)) {
			try {
				await upgradePasswordHash(user.id, verifiedHash!, await hashPassword(password));
				logger.info('Password hash upgraded', { userId: user.id });
			} catch (err) {
				logger.warn('Password rehash failed', {
					userId: user.id,
					message: err instanceof Error ? err.message : String(err)
				});
			}
		}

		throw redirect(303, isValidRedirectPath(redirectPath) ? redirectPath : '/map');
	},

	// First-run only: create the initial admin account while km_users is empty.
	setup: async (event) => {
		const { request, cookies } = event;
		if (accountCreateRetryAfter(event) > 0) {
			return fail(429, { setupError: TOO_MANY_ATTEMPTS });
		}
		const fields = validateNewAccount(await request.formData());
		if (typeof fields === 'string') return fail(400, { setupError: fields });

		// Re-check inside the action — the page-load check is not a guard
		if ((await userCount()) > 0) {
			return fail(403, { setupError: 'Setup is already completed' });
		}

		// Hash before taking a pool client; the insert itself is atomic against a concurrent setup.
		const passwordHash = await hashPassword(fields.password);
		let id: number | null;
		try {
			id = await createFirstAdmin(fields.username, passwordHash);
		} catch (err) {
			if (err instanceof Error && err.message.includes('km_users_username_key')) {
				return fail(400, { setupError: `Username "${fields.username}" is already taken` });
			}
			throw err;
		}
		if (id === null) return fail(403, { setupError: 'Setup is already completed' });
		const token = await createSession(id);
		if (!token) throw error(500, 'Could not start a session');
		cookies.set(SESSION_COOKIE, token, sessionCookieOptions(event));
		logger.info('First-run setup: admin account created', { id, username: fields.username });
		await audit({ id, username: fields.username }, 'setup', `user:${id}`);

		throw redirect(303, '/map');
	},

	// Self-registration of a non-admin account, gated by KM_REGISTRATION (like
	// Traccar's server registration flag).
	register: async (event) => {
		const { request, cookies } = event;
		if (accountCreateRetryAfter(event) > 0) {
			return fail(429, { registerError: TOO_MANY_ATTEMPTS });
		}
		if (!(await registrationEnabled())) {
			return fail(403, { registerError: 'Registration is disabled' });
		}

		const fields = validateNewAccount(await request.formData());
		if (typeof fields === 'string') return fail(400, { registerError: fields });

		let id: number;
		try {
			id = await createUser({
				username: fields.username,
				name: fields.username,
				email: '',
				passwordHash: await hashPassword(fields.password),
				isAdmin: false
			});
		} catch (err) {
			if (err instanceof Error && err.message.includes('km_users_username_key')) {
				return fail(400, { registerError: `Username "${fields.username}" is already taken` });
			}
			throw err;
		}
		const token = await createSession(id);
		if (!token) throw error(500, 'Could not start a session');
		cookies.set(SESSION_COOKIE, token, sessionCookieOptions(event));
		logger.info('Self-registration', { id, username: fields.username });
		await audit({ id, username: fields.username }, 'register', `user:${id}`);

		throw redirect(303, '/map');
	}
};
