import { json, error, type RequestEvent } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/security/permissions';
import { setSetting, deleteSetting } from '$lib/server/settings';
import { getSettingSchema } from '$lib/server/config/keys';
import { audit } from '$lib/server/security/audit';
import { loadDriveRules } from '$lib/server/driveRules';

export async function PUT(event: RequestEvent) {
	const admin = requireAdmin(event.locals);
	const key = event.params.key!;
	const body = await event.request.json().catch(() => null);
	if (!body || !('value' in body)) throw error(400, 'Body must be { "value": ... }');

	const invalid = await setSetting(key, body.value, admin.id);
	if (invalid) throw error(400, invalid);
	await loadDriveRules(true);

	await audit(admin, 'setting-update', `setting:${key}`, { value: body.value });
	return json({ key, value: body.value });
}

export async function DELETE(event: RequestEvent) {
	const admin = requireAdmin(event.locals);
	const key = event.params.key!;
	if (!getSettingSchema(key)) throw error(400, `Unknown setting key: ${key}`);
	await deleteSetting(key);
	await loadDriveRules(true);
	await audit(admin, 'setting-revert', `setting:${key}`);
	return new Response(null, { status: 204 });
}
