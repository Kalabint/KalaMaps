import { redirect } from '@sveltejs/kit';
import type { RequestEvent } from '@sveltejs/kit';
import { kmQuery } from '$lib/server/storage/kalamapsDb';

// /settings has no content of its own: land on the first page. For an admin that
// is Connections for as long as no Traccar is connected, since every other page
// stays empty until then.
export const load = async ({ locals }: RequestEvent) => {
	if (locals.user?.isAdmin) {
		const r = await kmQuery('SELECT 1 FROM km_connections LIMIT 1');
		if (r.rowCount === 0) throw redirect(302, '/settings/connections');
	}
	throw redirect(302, '/settings/devices');
};
