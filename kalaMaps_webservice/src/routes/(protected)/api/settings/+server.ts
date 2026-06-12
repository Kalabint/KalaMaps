import { json, type RequestEvent } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/security/permissions';
import { listSettings, SETTINGS_REGISTRY } from '$lib/server/settings';

export async function GET(event: RequestEvent) {
	requireAdmin(event.locals);
	const prefix = event.url.searchParams.get('prefix') ?? undefined;
	const settings = await listSettings(prefix);
	const schema = prefix
		? SETTINGS_REGISTRY.filter((s) => s.key.startsWith(prefix))
		: SETTINGS_REGISTRY;
	return json({ settings, schema });
}
