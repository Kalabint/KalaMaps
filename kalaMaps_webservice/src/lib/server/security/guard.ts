import { error } from '@sveltejs/kit';
import type { SessionUser } from '$lib/types';

export function requireAdmin(locals: App.Locals): SessionUser {
	const user = locals.user;
	if (!user?.isAdmin) throw error(403, 'Admin only');
	return user;
}

/**
 * Open-redirect protection: only relative in-app paths pass.
 */
export function isValidRedirectPath(path: string | null): boolean {
	if (!path) return false;
	if (!path.startsWith('/')) return false;
	if (path.startsWith('//')) return false;
	if (/^\/[a-zA-Z][a-zA-Z0-9+.-]*:/i.test(path)) return false;
	return true;
}
