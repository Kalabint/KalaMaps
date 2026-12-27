import { error, type RequestEvent } from '@sveltejs/kit';
import { deleteRule, patchRule } from '$lib/server/storage/messages';
import { parseRulePatch } from '$lib/utils/messages';

/** PATCH and DELETE of the caller's own rule; another user's id answers 404. */
function ruleId(event: RequestEvent): number {
	const id = Number(event.params.id);
	if (!Number.isSafeInteger(id) || id <= 0) throw error(404, 'No such rule');
	return id;
}

export async function PATCH(event: RequestEvent) {
	const id = ruleId(event);
	const patch = parseRulePatch(await event.request.json().catch(() => null));
	if (typeof patch === 'string') throw error(400, patch);
	if (!(await patchRule(event.locals.user!.id, id, patch))) throw error(404, 'No such rule');
	return new Response(null, { status: 204 });
}

export async function DELETE(event: RequestEvent) {
	if (!(await deleteRule(event.locals.user!.id, ruleId(event)))) throw error(404, 'No such rule');
	return new Response(null, { status: 204 });
}
