import type { PageServerLoad } from './$types';
import { listUsers } from '$lib/server/users';
import { requireAdmin } from '$lib/server/security/permissions';
import { accountSources } from './accountSource.server';

export const load: PageServerLoad = async ({ locals }) => {
	requireAdmin(locals);
	const source = await accountSources();
	return { users: (await listUsers()).map((u) => ({ ...u, source: source(u) })) };
};
