/** The page of one user, `new` for one to be made: account, access and devices in one Save. */
import { error, fail } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { logger } from '$lib/logger';
import { createUser, deleteUser, listUsers, updateUser } from '$lib/server/users';
import { listDevices, setUserDevices } from '$lib/server/devices';
import { hashPassword } from '$lib/server/security/password';
import { audit } from '$lib/server/security/audit';
import { requireAdmin } from '$lib/server/security/permissions';
import { resolveOidcConfig } from '$lib/server/connections';
import { deviceRefKey, parseDeviceRefKey, type DeviceRef } from '$lib/deviceRef';
import type { SessionUser } from '$lib/types';
import { accountSources } from '../accountSource.server';

/** The account of the address, null for `new`; an id nobody has answers 404. */
async function userOf(id: string) {
	if (id === 'new') return null;
	const user = (await listUsers()).find((u) => String(u.id) === id);
	if (!user) throw error(404, 'Unknown user');
	return user;
}

export const load: PageServerLoad = async ({ locals, params }) => {
	const admin = requireAdmin(locals);
	const user = await userOf(params.id);
	const oidc = await resolveOidcConfig();
	return {
		// Not `user`: page data hides the layouts', where that is who is signed in.
		account: user,
		// The sign-in in use is this account's only where the issuers are one.
		signIn: !!user?.oidcSub && oidc.enabled && user.oidcIssuer === oidc.issuer,
		source: user ? (await accountSources())(user) : ('' as const),
		own: user?.id === admin.id,
		devices: await listDevices()
	};
};

/** The posted devices; null where a value names none. */
function postedDevices(form: FormData): DeviceRef[] | null {
	const posted = form.getAll('deviceIds').map((v) => parseDeviceRefKey(String(v)));
	const devices = posted.filter((d) => d !== null);
	return devices.length === posted.length ? devices : null;
}

async function grant(admin: SessionUser, id: number, devices: DeviceRef[]) {
	await setUserDevices(id, devices);
	logger.info('User devices set', { id, count: devices.length, by: admin.id });
	await audit(admin, 'user-set-devices', `user:${id}`, { deviceIds: devices.map(deviceRefKey) });
}

export const actions: Actions = {
	save: async ({ request, locals, params }) => {
		const admin = requireAdmin(locals);
		const user = await userOf(params.id);
		const form = await request.formData();
		const text = (key: string) => String(form.get(key) ?? '').trim();

		// Each part is sent or left alone: the account by its Name field, the devices by
		// their marker. Without the marker, no ids must never read as "no devices".
		const accountSent = !user || form.has('name');
		const devicesSent = form.has('devices');

		// Everything is checked before anything is written.
		const devices = devicesSent ? postedDevices(form) : [];
		if (!devices) return fail(400, { error: 'Devices: reload the page and try again.' });

		const username = user?.username ?? text('username');
		const password = String(form.get('password') ?? '');
		// An unticked box posts nothing at all.
		const isAdmin = form.has('isAdmin');
		const disabled = !form.has('active');
		const readonly = !form.has('passwordChange');
		const expiresRaw = text('expiresAt');
		// The field holds a day: an unchanged one keeps the stored time of it.
		const sameDay = (user?.expiresAt?.slice(0, 10) ?? '') === expiresRaw;
		const expiresAt = sameDay
			? user?.expiresAt
				? new Date(user.expiresAt)
				: null
			: expiresRaw
				? new Date(expiresRaw)
				: null;

		if (accountSent) {
			if (!username) return fail(400, { error: 'Required: a user name is needed.' });
			if ((!user || password) && password.length < 8) {
				return fail(400, { error: 'Required: the password needs at least 8 characters.' });
			}
			if (user?.id === admin.id && (!isAdmin || disabled)) {
				return fail(400, { error: 'Access: you cannot demote or disable your own account.' });
			}
			if (expiresAt && isNaN(expiresAt.getTime())) {
				return fail(400, { error: 'Access: the expiry date is not a date.' });
			}
		}

		const account = {
			name: text('name') || username,
			email: text('email'),
			isAdmin,
			disabled,
			expiresAt,
			readonly
		};
		const changed =
			!!user &&
			accountSent &&
			(!!password ||
				!sameDay ||
				account.name !== user.name ||
				account.email !== user.email ||
				isAdmin !== user.isAdmin ||
				disabled !== user.disabled ||
				readonly !== user.readonly);

		let id: number;
		if (!user) {
			try {
				id = await createUser({
					username,
					name: account.name,
					email: account.email,
					passwordHash: await hashPassword(password),
					isAdmin
				});
			} catch (err) {
				if (err instanceof Error && err.message.includes('km_users_username_key')) {
					return fail(400, { error: `Required: the user name “${username}” is already taken.` });
				}
				throw err;
			}
			logger.info('User created', { id, username, by: admin.id });
			await audit(admin, 'user-create', `user:${id}`, { username, isAdmin });
		} else id = user.id;

		// What is stored so far, for the sentence of a refusal.
		let done = user ? '' : 'The user is created';
		try {
			// A new account is enabled, may change its password and never expires.
			if (changed || (!user && (disabled || readonly || expiresAt))) {
				await updateUser(id, {
					...account,
					passwordHash: user && password ? await hashPassword(password) : undefined
				});
				logger.info('User updated', { id, by: admin.id });
				await audit(admin, 'user-update', `user:${id}`, {
					isAdmin,
					disabled,
					expiresAt: expiresAt?.toISOString() ?? null,
					readonly,
					passwordChanged: Boolean(user && password)
				});
				done = user ? 'The account is saved' : done;
			}
			if (devicesSent) await grant(admin, id, devices);
		} catch (err) {
			logger.error('User save failed', { id, error: String(err) });
			const part = devicesSent ? 'the rest' : 'the access';
			return fail(500, {
				error: done ? `${done}, ${part} is not. Try again.` : 'Not saved. Try again.',
				createdId: user ? undefined : id
			});
		}
		return { saved: id };
	},

	delete: async ({ locals, params }) => {
		const admin = requireAdmin(locals);
		const user = await userOf(params.id);
		if (!user) throw error(404, 'Unknown user');
		if (user.id === admin.id) {
			return fail(400, { error: 'You cannot delete your own account.' });
		}
		await deleteUser(user.id, admin.id);
		logger.info('User deleted', { id: user.id, by: admin.id });
		await audit(admin, 'user-delete', `user:${user.id}`);
		return { deleted: user.id };
	}
};
