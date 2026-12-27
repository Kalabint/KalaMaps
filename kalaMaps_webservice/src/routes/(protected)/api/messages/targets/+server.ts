import { error, json, type RequestEvent } from '@sveltejs/kit';
import { audit } from '$lib/server/security/audit';
import { requireAdmin } from '$lib/server/security/permissions';
import { listTargets, saveTarget } from '$lib/server/storage/messages';
import { parseTargetInput } from '$lib/utils/messages';

/** Where messages go: an administrator's to see and to set. Users get names with their rules. */
export async function GET(event: RequestEvent) {
	requireAdmin(event.locals);
	return json({ targets: await listTargets() });
}

export async function POST(event: RequestEvent) {
	const admin = requireAdmin(event.locals);
	const input = parseTargetInput(await event.request.json().catch(() => null));
	if (typeof input === 'string') throw error(400, input);
	const id = await saveTarget(null, input);
	if (id === 'name') throw error(409, 'A target of this name exists');
	await audit(admin, 'message-target-create', input.name, { kind: input.kind });
	return json({ id }, { status: 201 });
}
