import { error, json, type RequestEvent } from '@sveltejs/kit';
import { send } from '$lib/server/messages/send';
import { outgoing, whenText } from '$lib/server/messages/text';
import { requireAdmin } from '$lib/server/security/permissions';
import { getTarget } from '$lib/server/storage/messages';

/** A message marked as a test, and what the target answered. */
export async function POST(event: RequestEvent) {
	requireAdmin(event.locals);
	const target = await getTarget(Number(event.params.id) || 0);
	if (!target) throw error(404, 'No such target');
	const now = Date.now();
	const answer = await send(
		outgoing(target, {
			id: 0,
			event: 'test',
			device: 'Test device',
			time: new Date(now).toISOString(),
			title: 'KalaMaps test message',
			text: `KalaMaps test message, ${whenText(now, 'UTC')} UTC`
		})
	);
	return json(answer);
}
