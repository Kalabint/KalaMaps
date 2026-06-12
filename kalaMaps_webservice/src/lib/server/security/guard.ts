import { error } from '@sveltejs/kit';
import type { SessionUser } from '$lib/types';

export function requireAdmin(locals: App.Locals): SessionUser {
	const user = locals.user;
	if (!user?.isAdmin) throw error(403, 'Admin only');
	return user;
}
