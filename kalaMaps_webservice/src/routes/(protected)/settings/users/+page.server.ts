import type { Actions, PageServerLoad } from './$types';
import { fail } from '@sveltejs/kit';
import { logger } from '$lib/logger';
import { createUser, deleteUser, listUsers, updateUser } from '$lib/server/users';
import { listDevices, setUserDevices } from '$lib/server/devices';
import { hashPassword } from '$lib/server/security/password';
import { audit } from '$lib/server/security/audit';
import { requireAdmin } from '$lib/server/security/permissions';
import { listConnections } from '$lib/server/connections';
import { DEVICE_POLL_S, userSyncFailure } from '$lib/server/devicePoller';
import { getEffectiveSetting } from '$lib/server/settings';
import { deviceRefKey, parseDeviceRefKey } from '$lib/deviceRef';

/** What the automatic user sync does, or why it did not; null where no Traccar is asked. */
async function userSync() {
	const polled = (await listConnections()).filter(
		(c) => c.enabled && c.apiUrl && c.hasServiceToken
	);
	if (polled.length === 0) return null;
	return {
		minutes: Math.round(DEVICE_POLL_S / 60),
		autoEnable: (await getEffectiveSetting('webservice.oidc_auto_enable')) === true,
		failures: polled.flatMap((c) => {
			const failure = userSyncFailure(c.serverId);
			return failure ? [{ serverId: c.serverId, name: c.name || c.serverId, ...failure }] : [];
		})
	};
}

export const load: PageServerLoad = async ({ locals }) => {
	requireAdmin(locals);
	return {
		users: await listUsers(),
		devices: await listDevices(),
		userSync: await userSync()
	};
};

export const actions: Actions = {
	create: async ({ request, locals }) => {
		requireAdmin(locals);
		const form = await request.formData();
		const username = String(form.get('username') ?? '').trim();
		const name = String(form.get('name') ?? '').trim();
		const email = String(form.get('email') ?? '').trim();
		const password = String(form.get('password') ?? '');
		const isAdmin = form.get('isAdmin') === 'on';

		if (!username) return fail(400, { createError: 'Username is required' });
		if (password.length < 8)
			return fail(400, { createError: 'Password must be at least 8 characters' });

		try {
			const id = await createUser({
				username,
				name: name || username,
				email,
				passwordHash: await hashPassword(password),
				isAdmin
			});
			logger.info('User created', { id, username, by: locals.user!.id });
			await audit(locals.user!, 'user-create', `user:${id}`, { username, isAdmin });
		} catch (err) {
			if (err instanceof Error && err.message.includes('km_users_username_key')) {
				return fail(400, { createError: `Username "${username}" is already taken` });
			}
			throw err;
		}
		return { created: username };
	},

	update: async ({ request, locals }) => {
		const admin = requireAdmin(locals);
		const form = await request.formData();
		const id = parseInt(String(form.get('id')));
		if (isNaN(id)) return fail(400, { updateError: 'Invalid user id' });

		const isAdmin = form.get('isAdmin') === 'on';
		// The checkbox is ACTIVE (ticked = enabled), so an absent field means disable —
		// an unticked checkbox posts nothing at all.
		const disabled = form.get('active') !== 'on';
		// Same polarity: ticked "Password change" = allowed; unticked sets readonly.
		const readonly = form.get('passwordChange') !== 'on';
		if (id === admin.id && (!isAdmin || disabled)) {
			return fail(400, { updateError: 'You cannot demote or disable your own account' });
		}

		const password = String(form.get('password') ?? '');
		if (password && password.length < 8) {
			return fail(400, { updateError: 'Password must be at least 8 characters' });
		}

		const expiresRaw = String(form.get('expiresAt') ?? '').trim();
		let expiresAt: Date | null = null;
		if (expiresRaw) {
			expiresAt = new Date(expiresRaw);
			if (isNaN(expiresAt.getTime())) {
				return fail(400, { updateError: 'Invalid expiration date' });
			}
		}

		await updateUser(id, {
			name: String(form.get('name') ?? '').trim(),
			email: String(form.get('email') ?? '').trim(),
			isAdmin,
			disabled,
			expiresAt,
			readonly,
			passwordHash: password ? await hashPassword(password) : undefined
		});

		// Device grants are deliberately NOT touched here — they are their own action
		// below. This form does not post `deviceIds`, so calling setUserDevices from it
		// would resolve to an empty list and wipe every grant the user holds on each Save.
		logger.info('User updated', { id, by: admin.id });
		await audit(admin, 'user-update', `user:${id}`, {
			isAdmin,
			disabled,
			expiresAt: expiresAt?.toISOString() ?? null,
			readonly,
			passwordChanged: Boolean(password)
		});
		return { updated: id };
	},

	// Device access, split off from `update` the way Traccar splits UserPage (attributes,
	// behind Save) from UserConnectionsPage (permissions, written as they are toggled).
	setDevices: async ({ request, locals }) => {
		const admin = requireAdmin(locals);
		const form = await request.formData();
		const id = parseInt(String(form.get('id')));
		if (isNaN(id)) return fail(400, { devicesError: 'Invalid user id' });

		const posted = form.getAll('deviceIds').map((v) => parseDeviceRefKey(String(v)));
		const devices = posted.filter((d) => d !== null);
		// The set is replaced whole: a value that names no server must not empty it.
		if (devices.length !== posted.length) {
			return fail(400, { devicesError: 'Reload the page and try again' });
		}
		await setUserDevices(id, devices);

		logger.info('User devices set', { id, count: devices.length, by: admin.id });
		await audit(admin, 'user-set-devices', `user:${id}`, {
			deviceIds: devices.map(deviceRefKey)
		});
		return { devicesSaved: id };
	},

	delete: async ({ request, locals }) => {
		const admin = requireAdmin(locals);
		const form = await request.formData();
		const id = parseInt(String(form.get('id')));
		if (isNaN(id)) return fail(400, { deleteError: 'Invalid user id' });
		if (id === admin.id) {
			return fail(400, { deleteError: 'You cannot delete your own account' });
		}
		await deleteUser(id, admin.id);
		logger.info('User deleted', { id, by: admin.id });
		await audit(admin, 'user-delete', `user:${id}`);
		return { deleted: id };
	}
};
