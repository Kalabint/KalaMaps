import { json, error, type RequestEvent } from '@sveltejs/kit';
import { requireAdmin } from '$lib/server/security/permissions';
import { demoState, loadDemo, removeDemo } from '$lib/server/demo';
import { audit } from '$lib/server/security/audit';

/** GET /api/demo: whether the demo data is there and how far its load is. */
export async function GET(event: RequestEvent) {
	requireAdmin(event.locals);
	return json(await demoState());
}

/** POST /api/demo: loads the demo data. 409 while any device exists. */
export async function POST(event: RequestEvent) {
	const admin = requireAdmin(event.locals);
	const refused = await loadDemo(admin.id);
	if (refused) throw error(409, refused.error);
	await audit(admin, 'demo-load', 'demo');
	return json({ ok: true }, { status: 201 });
}

/** DELETE /api/demo: deletes the demo devices; the loader removes their positions. */
export async function DELETE(event: RequestEvent) {
	const admin = requireAdmin(event.locals);
	const removed = await removeDemo(admin.id);
	await audit(admin, 'demo-remove', 'demo', { removed });
	return json({ ok: true, removed });
}
