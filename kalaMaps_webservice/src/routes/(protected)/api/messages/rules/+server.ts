import { requestOrigin } from '$lib/server/security/requestIdentity';
import { error, json, type RequestEvent } from '@sveltejs/kit';
import { requireDeviceAccess } from '$lib/server/security/permissions';
import { listRules, listTargetNames, RULES_MAX, saveRule } from '$lib/server/storage/messages';
import { parseRuleInput } from '$lib/utils/messages';

/**
 * GET: the caller's own rules and the targets by name. POST: make one for a device
 * granted to the caller.
 */
export async function GET(event: RequestEvent) {
	return json({
		rules: await listRules(event.locals.user!.id),
		targets: await listTargetNames()
	});
}

export async function POST(event: RequestEvent) {
	const input = parseRuleInput(await event.request.json().catch(() => null));
	if (typeof input === 'string') throw error(400, input);
	await requireDeviceAccess(event.locals, input.serverId, input.deviceId);
	const id = await saveRule(event.locals.user!.id, input, requestOrigin(event));
	if (id === 'place') throw error(404, 'No such place');
	if (id === 'target') throw error(404, 'No such target');
	if (id === 'full') throw error(409, `At most ${RULES_MAX} rules`);
	return json({ id }, { status: 201 });
}
