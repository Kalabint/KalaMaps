import { error, type RequestEvent } from '@sveltejs/kit';
import { audit } from '$lib/server/security/audit';
import { requireAdmin } from '$lib/server/security/permissions';
import { deleteTarget, saveTarget } from '$lib/server/storage/messages';
import { parseTargetInput } from '$lib/utils/messages';

function targetId(event: RequestEvent): number {
	const id = Number(event.params.id);
	if (!Number.isSafeInteger(id) || id <= 0) throw error(404, 'No such target');
	return id;
}

export async function PUT(event: RequestEvent) {
	const admin = requireAdmin(event.locals);
	const id = targetId(event);
	const body = await event.request.json().catch(() => null);
	const input = parseTargetInput(body);
	if (typeof input === 'string') throw error(400, input);
	const saved = await saveTarget(id, input, body.clearToken === true);
	if (saved === null) throw error(404, 'No such target');
	if (saved === 'name') throw error(409, 'A target of this name exists');
	await audit(admin, 'message-target-update', input.name, { kind: input.kind });
	return new Response(null, { status: 204 });
}

/** Its rules go with it. */
export async function DELETE(event: RequestEvent) {
	const admin = requireAdmin(event.locals);
	const id = targetId(event);
	if (!(await deleteTarget(id))) throw error(404, 'No such target');
	await audit(admin, 'message-target-delete', String(id), {});
	return new Response(null, { status: 204 });
}
