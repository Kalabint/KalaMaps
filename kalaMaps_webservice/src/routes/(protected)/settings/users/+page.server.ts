import type { Actions, PageServerLoad } from './$types';
import { fail } from '@sveltejs/kit';
import { logger } from '$lib/logger';
import { createUser, deleteUser, listUsers, updateUser, setUserDisabled } from '$lib/server/users';
import { listDevices, setUserDevices } from '$lib/server/devices';
import { hashPassword } from '$lib/server/security/password';
import { audit } from '$lib/server/security/audit';
import { requireAdmin } from '$lib/server/security/permissions';

export const load: PageServerLoad = async ({ locals }) => {
	requireAdmin(locals);
	return {
		users: await listUsers(),
		devices: await listDevices()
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
		return { created: true };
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
			passwordHash: password ? await hashPassword(password) : undefined
		});

		const deviceIds = form
			.getAll('deviceIds')
			.map((v) => parseInt(String(v)))
			.filter((n) => !isNaN(n));
		await setUserDevices(id, deviceIds);

		logger.info('User updated', { id, by: admin.id });
		await audit(admin, 'user-update', `user:${id}`, {
			isAdmin,
			disabled,
			expiresAt: expiresAt?.toISOString() ?? null,
			passwordChanged: Boolean(password),
			deviceIds
		});
		return { updated: id };
	},

	// Inline enable/disable from the Accounts table (admin-guarded; can't disable self).
	setDisabled: async ({ request, locals }) => {
		const admin = requireAdmin(locals);
		const form = await request.formData();
		const id = parseInt(String(form.get('id')));
		if (isNaN(id)) return fail(400, { updateError: 'Invalid user id' });
		// The checkbox is ACTIVE (ticked = enabled), so an absent field means disable —
		// an unticked checkbox posts nothing at all.
		const disabled = form.get('active') !== 'on';
		if (id === admin.id && disabled) {
			// rowError carries the id so the page can show this AT the offending row's
			// checkbox rather than as a banner above the table, which shifted the whole list.
			return fail(400, { updateError: 'You cannot disable your own account', rowError: id });
		}
		await setUserDisabled(id, disabled);
		logger.info('User disabled flag set', { id, disabled, by: admin.id });
		await audit(admin, 'user-set-disabled', `user:${id}`, { disabled });
		return { updated: id };
	},

	delete: async ({ request, locals }) => {
		const admin = requireAdmin(locals);
		const form = await request.formData();
		const id = parseInt(String(form.get('id')));
		if (isNaN(id)) return fail(400, { deleteError: 'Invalid user id' });
		if (id === admin.id) {
			return fail(400, { deleteError: 'You cannot delete your own account' });
		}
		await deleteUser(id);
		logger.info('User deleted', { id, by: admin.id });
		await audit(admin, 'user-delete', `user:${id}`);
		return { deleted: id };
	}
};
