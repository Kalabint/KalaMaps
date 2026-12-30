import { error } from '@sveltejs/kit';
import type { SessionUser } from '$lib/types';
import { getEffectiveSetting } from '$lib/server/settings';
import { requireAdmin } from '$lib/server/security/permissions';

export async function commentsEnabled(): Promise<boolean> {
	return (await getEffectiveSetting('webservice.comments_enabled')) === true;
}

/** 404 while the setting is off, for everyone; then administrators only. */
export async function requireComments(locals: App.Locals): Promise<SessionUser> {
	if (!(await commentsEnabled())) throw error(404, 'Not found');
	return requireAdmin(locals);
}

/** The [id] of a route. */
export function commentId(raw: string | undefined): number {
	const id = Number(raw);
	if (!Number.isSafeInteger(id) || id < 1) throw error(404, 'No such comment');
	return id;
}
